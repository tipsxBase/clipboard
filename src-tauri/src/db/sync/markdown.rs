use super::{super::Database, *};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Default, Serialize)]
pub struct Report {
    pub files: Vec<String>,
    pub warnings: Vec<String>,
}
struct Note {
    group: String,
    title: String,
    body: String,
}
pub struct Plan {
    notes: Vec<Note>,
    pub report: Report,
}
fn safe(s: &str) -> String {
    let name: String = s
        .chars()
        .take(100)
        .map(|ch| {
            if ch.is_control() || r#"\/:*?"<>|"#.contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let name = name.trim_matches(['.', ' ']);
    if name.is_empty() {
        "Untitled".into()
    } else {
        name.into()
    }
}
fn images(text: &str, mut convert: impl FnMut(&str) -> Res<String>, report: &mut Report) -> String {
    let re =
        regex::Regex::new(r#"(!\[[^\]\n]*\]\()([^)\n]+?)((?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\))"#)
            .unwrap();
    let mut out = String::new();
    let mut fence = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            let mark = &trimmed[..3];
            if fence == Some(mark) {
                fence = None
            } else if fence.is_none() {
                fence = Some(mark)
            }
            out.push_str(line);
            continue;
        }
        if fence.is_some() || line.starts_with("    ") {
            out.push_str(line);
            continue;
        }
        out.push_str(
            &re.replace_all(line, |cap: &regex::Captures| match convert(&cap[2]) {
                Ok(dest) => format!("{}{}{}", &cap[1], dest, &cap[3]),
                Err(err) => {
                    report.warnings.push(err);
                    cap[0].into()
                }
            }),
        );
    }
    out
}
fn collect(path: &Path, files: &mut Vec<PathBuf>, depth: usize) -> Res<()> {
    if depth > 16 || files.len() > 2000 {
        return Err("Directory too large".into());
    }
    if path.is_symlink() {
        return Ok(());
    }
    if path.is_dir() {
        for file in fs::read_dir(path).map_err(|_| "Unreadable directory")? {
            let f = file.map_err(|_| "Unreadable entry")?;
            if !f.file_name().to_string_lossy().starts_with('.') {
                collect(&f.path(), files, depth + 1)?
            }
        }
    } else if path.is_file()
        && path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("md"))
    {
        files.push(path.into())
    }
    Ok(())
}
impl Database {
    pub fn preview_markdown(&self, path: &Path) -> Res<Plan> {
        let mut paths = vec![];
        collect(path, &mut paths, 0)?;
        paths.sort();
        let mut report = Report::default();
        let mut notes = vec![];
        let mut budget = store::MAX;
        for file in paths {
            let dir = file.parent().ok_or("Invalid source")?;
            let title = file
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let group = dir
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            if file.metadata().map_err(|_| "Missing note")?.len() > budget as u64 {
                return Err("Import exceeds 64 MiB".into());
            }
            let Ok(raw) = fs::read_to_string(&file) else {
                report.warnings.push(format!("Unreadable: {title}"));
                continue;
            };
            let body = images(
                &raw,
                |reference| {
                    if reference.starts_with("data:image/") {
                        return Ok(reference.into());
                    }
                    let s = percent_encoding::percent_decode_str(reference)
                        .decode_utf8()
                        .map_err(|_| "Invalid link")?;
                    if s.contains(':') || Path::new(s.as_ref()).is_absolute() {
                        return Err(format!("External image skipped: {title}"));
                    }
                    let data = assets::read(dir, &dir.join(s.as_ref()))?;
                    Ok(format!(
                        "data:image/{};base64,{}",
                        assets::image_type(&data)?,
                        STANDARD.encode(data)
                    ))
                },
                &mut report,
            );
            budget = budget
                .checked_sub(body.len())
                .ok_or("Import exceeds 64 MiB")?;
            if self
                .conn
                .lock()
                .unwrap()
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM knowledge_items WHERE title=?)",
                    [&title],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(sql)?
            {
                report.warnings.push(format!("Duplicate: {title}"))
            }
            report.files.push(format!("{group}/{title}"));
            notes.push(Note { group, title, body });
        }
        Ok(Plan { notes, report })
    }
    pub fn import_markdown(&self, plan: Plan, keep: bool) -> Res<Report> {
        let mut report = plan.report;
        report.files.clear();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction().map_err(sql)?;
        let mut links = vec![];
        for note in plan.notes {
            let mut title = note.title.clone();
            let mut i = 1;
            while tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM knowledge_items WHERE title=?)",
                    [&title],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(sql)?
            {
                if !keep {
                    break;
                }
                i += 1;
                title = format!("{} ({i})", note.title);
            }
            if !keep
                && tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM knowledge_items WHERE title=?)",
                        [&title],
                        |r| r.get::<_, bool>(0),
                    )
                    .map_err(sql)?
            {
                continue;
            }
            tx.execute("INSERT INTO knowledge_groups(name,created_at,updated_at) SELECT ?1,?2,?2 WHERE NOT EXISTS(SELECT 1 FROM knowledge_groups WHERE name=?1)",params![note.group,Self::now_string()]).map_err(sql)?;
            let group = tx
                .query_row(
                    "SELECT id FROM knowledge_groups WHERE name=? ORDER BY id LIMIT 1",
                    [note.group],
                    |r| r.get(0),
                )
                .map_err(sql)?;
            let item = Self::insert_knowledge_item(
                &tx,
                title.clone(),
                String::new(),
                note.body,
                Some(group),
                "manual".into(),
                None,
                vec![],
                None,
            )
            .map_err(sql)?;
            links.push((item.id, Self::extract_wikilinks(&item.content)));
            report.files.push(title);
        }
        for (id, titles) in links {
            Self::update_item_links(&tx, id, &titles).map_err(sql)?;
        }
        tx.commit().map_err(sql)?;
        Ok(report)
    }
    pub fn export_markdown(
        &self,
        root: &Path,
        image_dir: &Path,
        group: Option<i64>,
        article: Option<i64>,
        keep: bool,
    ) -> Res<Report> {
        let mut report = Report::default();
        if root.join("clipo-v1.json").exists() {
            return Err("Choose a folder outside the sync repository".into());
        }
        let groups = self.get_knowledge_groups().map_err(sql)?;
        let items = if let Some(id) = article {
            vec![self
                .get_knowledge_item(id)
                .map_err(sql)?
                .ok_or("Article unavailable")?]
        } else {
            self.list_knowledge_items(None, Some(group.ok_or("Select a group")?), false)
                .map_err(sql)?
        };
        for item in items.into_iter().filter(|i| i.status == "active") {
            let group = groups
                .iter()
                .find(|g| Some(g.id) == item.knowledge_group_id)
                .ok_or("Missing group")?;
            let dir = root.join(safe(&group.name));
            if dir.is_symlink() || dir.join("assets").is_symlink() {
                return Err("Unsafe destination".into());
            }
            fs::create_dir_all(&dir).map_err(|_| "Cannot create group")?;
            let title = safe(&item.title);
            let mut path = dir.join(format!("{title}.md"));
            let mut n = 1;
            while path.exists() && keep {
                n += 1;
                path = dir.join(format!("{title} ({n}).md"))
            }
            if path.exists() {
                report.warnings.push(format!("Skipped: {title}"));
                continue;
            }
            let body = images(
                &item.content,
                |src| {
                    if ![
                        "data:image/",
                        "asset://localhost/",
                        "http://asset.localhost/",
                        "https://asset.localhost/",
                    ]
                    .iter()
                    .any(|p| src.starts_with(p))
                    {
                        return Ok(src.into());
                    }
                    let data = assets::editor_image(image_dir, src)?;
                    let name = format!(
                        "{}.{}",
                        vault::hex(ring::digest::digest(&ring::digest::SHA256, &data).as_ref()),
                        assets::image_type(&data)?
                    );
                    let dest = dir.join("assets");
                    fs::create_dir_all(&dest).map_err(|_| "Cannot create assets")?;
                    assets::save(&dest, &name, &data)?;
                    Ok(format!("assets/{name}"))
                },
                &mut report,
            );
            let mut file =
                tempfile::NamedTempFile::new_in(&dir).map_err(|_| "Cannot create file")?;
            file.write_all(body.as_bytes())
                .map_err(|_| "Cannot write file")?;
            file.persist_noclobber(path)
                .map_err(|_| "Destination already exists")?;
            report.files.push(title)
        }
        Ok(report)
    }
}
#[test]
fn offline_round_trip() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("Group");
    fs::create_dir(&dir).unwrap();
    let db = Database::new(
        ":memory:",
        std::sync::Arc::new(crate::crypto::Crypto::new(root.path().join("key"))),
    )
    .unwrap();
    fs::write(
        dir.join("a.md"),
        "[[b]]\n```\n![code](pic.png)\n```\n![a](pic.png \"流程图\")\n![bad](../key)",
    )
    .unwrap();
    fs::write(dir.join("b.md"), "![b](pic.png)").unwrap();
    fs::write(dir.join("pic.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    queue::bind(&db.conn.lock().unwrap(), "test", false, false).unwrap();
    let p = db.preview_markdown(&dir).unwrap();
    assert_eq!(p.report.warnings.len(), 1);
    assert_eq!(db.import_markdown(p, false).unwrap().files.len(), 2);
    assert!(db
        .import_markdown(db.preview_markdown(&dir).unwrap(), false)
        .unwrap()
        .files
        .is_empty());
    let drafts = data::drafts(&db.conn.lock().unwrap(), "test", "core", "device", 1).unwrap();
    assert_eq!(drafts.len(), 3);
    let out = root.path().join("out");
    let id = db.get_knowledge_groups().unwrap()[0].id;
    assert_eq!(
        db.export_markdown(&out, root.path(), Some(id), None, false)
            .unwrap()
            .files
            .len(),
        2
    );
    let result = fs::read_to_string(out.join("Group/a.md")).unwrap();
    assert!(
        result.contains("[[b]]")
            && result.contains("![code](pic.png)")
            && result.contains("![a](assets/")
            && result.contains(" \"流程图\")")
    );
    assert_eq!(fs::read_dir(out.join("Group/assets")).unwrap().count(), 1);
    let fresh = Database::new(
        ":memory:",
        std::sync::Arc::new(crate::crypto::Crypto::new(root.path().join("other-key"))),
    )
    .unwrap();
    let roundtrip = fresh.preview_markdown(&out).unwrap();
    assert_eq!(
        fresh.import_markdown(roundtrip, false).unwrap().files.len(),
        2
    );
    assert_eq!(
        fresh
            .conn
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM knowledge_item_links", [], |r| r
                .get::<_, usize>(0))
            .unwrap(),
        1
    );
    let item = fresh
        .list_knowledge_items(None, None, false)
        .unwrap()
        .pop()
        .unwrap();
    assert!(item.content.contains("data:image/png;base64,"));
    let single = fresh
        .export_markdown(
            &root.path().join("single"),
            root.path(),
            None,
            Some(item.id),
            false,
        )
        .unwrap();
    assert_eq!(single.files.len(), 1);
}
