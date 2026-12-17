use super::*;
use crate::{crypto::Crypto, models::ClipboardItem};

const TEXT: &str = "[1,2]";
struct Fixture {
    _dir: tempfile::TempDir,
    path: PathBuf,
    db: Database,
    id: i64,
    host: PluginHost,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(
            dir.path().join("db"),
            Arc::new(Crypto::new(dir.path().join("key"))),
        )
        .unwrap();
        let item: ClipboardItem = serde_json::from_value(serde_json::json!({
            "content":TEXT,"kind":"text","timestamp":"2026-12-14 10:00:00"
        }))
        .unwrap();
        let id = db.insert_item(&item, 100).unwrap().0.unwrap().id.unwrap();
        let host = PluginHost::default();
        let path = dir.path().join("package");
        host.change(&path, Change::Install, None).unwrap();
        assert_eq!(
            host.begin(&path, &db, id, TEXT, "test".into()).unwrap_err(),
            "disabled"
        );
        host.change(&path, Change::Enable, None).unwrap();
        Self {
            _dir: dir,
            path,
            db,
            id,
            host,
        }
    }

    fn start(&self) -> Arc<AtomicBool> {
        self.host
            .begin(&self.path, &self.db, self.id, TEXT, "test".into())
            .unwrap()
    }

    fn finish(&self, flag: &Arc<AtomicBool>) -> Result<String, String> {
        self.host
            .finish(&self.path, &self.db, flag, Ok("preview".into()))
    }

    fn assert_no_copy(&self) {
        assert!(self
            .host
            .confirm(&self.path, &self.db, "test", |_| panic!("unexpected copy"))
            .is_err());
    }
}

#[test]
fn only_current_preview_can_be_copied_once() {
    let f = Fixture::new();
    let first = f.start();
    let second = f.start();
    assert!(first.load(Ordering::Acquire));
    assert_eq!(f.finish(&first).unwrap_err(), "cancelled");
    assert_eq!(f.finish(&second).unwrap(), "preview");
    assert!(f
        .host
        .confirm(&f.path, &f.db, "other", |_| panic!())
        .is_err());
    let mut copied = None;
    f.host
        .confirm(&f.path, &f.db, "test", |value| {
            copied = Some(value);
            Ok(())
        })
        .unwrap();
    assert_eq!(copied.as_deref(), Some("preview"));
    f.assert_no_copy();
}

#[test]
fn recheck_at_dispatch_delivery_and_copy() {
    let f = Fixture::new();
    assert!(f
        .host
        .begin(&f.path, &f.db, f.id, "stale", "wrong".into())
        .is_err());
    let running = f.start();
    assert!(f.db.toggle_sensitive(f.id).unwrap());
    assert!(f.finish(&running).is_err());
    assert!(f
        .host
        .begin(&f.path, &f.db, f.id, TEXT, "sensitive".into())
        .is_err());
    assert!(!f.db.toggle_sensitive(f.id).unwrap());
    f.finish(&f.start()).unwrap();
    f.db.delete_item(f.id).unwrap();
    f.assert_no_copy();
    assert!(f
        .host
        .begin(&f.path, &f.db, f.id, TEXT, "deleted".into())
        .is_err());
}

#[test]
fn revocation_and_cancel_discard_late_results() {
    let f = Fixture::new();
    let flag = f.start();
    f.host.cancel(Some("test"));
    assert!(flag.load(Ordering::Acquire));
    assert!(f.finish(&flag).is_err());
    let flag = f.start();
    f.host.change(&f.path, Change::Disable, None).unwrap();
    f.host.change(&f.path, Change::Enable, None).unwrap();
    assert!(flag.load(Ordering::Acquire));
    assert!(f.finish(&flag).is_err());
    f.finish(&f.start()).unwrap();
    f.host.change(&f.path, Change::Uninstall, None).unwrap();
    f.assert_no_copy();
    assert_eq!(package::status(Plugin::Json, &f.path), Status::Available);
}

#[test]
fn expired_preview_is_rejected() {
    let f = Fixture::new();
    f.finish(&f.start()).unwrap();
    f.host.0.lock().unwrap().as_mut().unwrap().started -= Duration::from_secs(121);
    f.assert_no_copy();
}

#[test]
fn daily_receipts_reject_renames_and_replay_only_once() {
    let f = Fixture::new();
    let g =
        f.db.create_knowledge_group("Plans".into(), None, None)
            .unwrap();
    assert_eq!(
        f.db.plugin_group_name(g.id).unwrap().as_deref(),
        Some("Plans")
    );
    let before = f.db.count_active_knowledge_items().unwrap();
    let create = || {
        f.db.commit_plugin_note("token", g.id, "Plans", "2026-12-14", "# 2026-12-14\n\n")
            .unwrap()
    };
    let (first, again) = std::thread::scope(|scope| {
        let handle = scope.spawn(create);
        (create(), handle.join().unwrap())
    });
    assert_eq!(first, again);
    let note = f.db.get_knowledge_item(first.unwrap()).unwrap().unwrap();
    assert_eq!(note.knowledge_group_id, Some(g.id));
    assert_eq!(note.content, "# 2026-12-14\n\n");
    f.db.update_knowledge_group(g.id, "Changed".into(), None, None)
        .unwrap();
    assert!(f
        .db
        .commit_plugin_note("other", g.id, "Plans", "date", "text")
        .unwrap()
        .is_none());
    assert_eq!(f.db.count_active_knowledge_items().unwrap(), before + 1);
}

#[test]
fn plugin_grants_are_independent_and_packages_cannot_be_swapped() {
    let f = Fixture::new();
    let host = workspace::WorkspaceHost::default();
    let root = f.path.parent().unwrap();
    let daily = root.join(Plugin::Daily.file());
    let selection = root.join(Plugin::Selection.file());
    assert!(host
        .change(
            Plugin::Daily,
            &daily,
            Change::Install,
            Some(Plugin::Selection.text_source().unwrap().into())
        )
        .is_err());
    for (plugin, path) in [(Plugin::Daily, &daily), (Plugin::Selection, &selection)] {
        assert_eq!(
            host.change(plugin, path, Change::Install, None).unwrap(),
            Status::Disabled
        );
        host.change(plugin, path, Change::Enable, None).unwrap();
    }
    host.change(Plugin::Daily, &daily, Change::Disable, None)
        .unwrap();
    assert_eq!(package::status(Plugin::Daily, &daily), Status::Disabled);
    assert_eq!(
        package::status(Plugin::Selection, &selection),
        Status::Enabled
    );
    assert_eq!(package::status(Plugin::Json, &f.path), Status::Enabled);
}

#[test]
fn retired_selection_plugin_is_not_an_ipc_target() {
    assert!(serde_json::from_str::<Plugin>(r#""selection""#).is_err());
    assert!(
        serde_json::from_str::<workspace::Target>(r#"{"kind":"selection","text":"abc"}"#).is_err()
    );
}

#[test]
#[cfg(target_os = "macos")]
fn local_preview_checks_package_again_on_delivery_and_copy() {
    let f = Fixture::new();
    let root = f.path.parent().unwrap();
    let sample = include_str!("../../../website/static/plugins/line-count.js");
    let id = "example.line-count";
    let hash = package::digest(sample);
    local::change(
        root,
        local::Action::Install {
            source: sample.into(),
        },
    )
    .unwrap();
    for finish in [false, true] {
        local::change(
            root,
            local::Action::Enable {
                id: id.into(),
                digest: hash.clone(),
            },
        )
        .unwrap();
        let (flag, program) = f
            .host
            .begin_call(
                &f.path,
                &f.db,
                f.id,
                TEXT,
                "test".into(),
                Some(LocalRequest {
                    id: id.into(),
                    digest: hash.clone(),
                }),
            )
            .unwrap();
        assert_eq!(program, sample);
        if finish {
            f.finish(&flag).unwrap();
        }
        local::change(root, local::Action::Disable { id: id.into() }).unwrap();
        if !finish {
            assert!(f.finish(&flag).is_err());
        }
        f.assert_no_copy();
    }
}
