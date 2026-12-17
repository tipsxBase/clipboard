//! Trusted host API. Only the runtime supplies a validated namespace.
use super::{plugin_private::Request, Database};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    Recent,
    Oldest,
    Title,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum CollectionRequest {
    List {
        query: String,
        sort: Sort,
        offset: usize,
        limit: usize,
    },
    Get {
        key: String,
    },
    Create {
        summary: String,
        value: String,
    },
    Update {
        key: String,
        revision: String,
        summary: String,
        value: String,
    },
    Rename {
        key: String,
        revision: String,
        summary: String,
    },
    Duplicate {
        key: String,
        revision: String,
        summary: String,
    },
    Delete {
        key: String,
        revision: String,
    },
}

impl CollectionRequest {
    pub fn changes_data(&self) -> bool {
        !matches!(self, Self::List { .. } | Self::Get { .. })
    }
}

fn title(text: String) -> Result<String, &'static str> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.chars().any(char::is_control) {
        return Err("title");
    }
    Ok(trimmed.to_owned())
}

impl Database {
    pub(crate) fn collection(
        &self,
        namespace: &str,
        request: CollectionRequest,
    ) -> Result<Value, &'static str> {
        use CollectionRequest::*;
        let access = |input| self.private_record(namespace, input);
        let create = |summary: String, value: String| {
            access(Request::Put {
                key: format!("{:032x}", rand::random::<u128>()),
                revision: None,
                summary: title(summary)?,
                value,
            })
        };
        let duplicate = matches!(&request, Duplicate { .. });
        match request {
            List {
                query,
                sort,
                offset,
                limit,
            } => {
                if !(1..=100).contains(&limit) || query.len() > 256 {
                    return Err("page");
                }
                let query = query.trim().to_lowercase();
                // Page in SQL unless encrypted titles must be compared.
                if query.is_empty() && !matches!(sort, Sort::Title) {
                    let (items, total) = self.private_summaries(
                        namespace,
                        matches!(sort, Sort::Oldest),
                        offset.try_into().map_err(|_| "page")?,
                        limit as i64,
                    )?;
                    return Ok(json!({"items":items,"total":total}));
                }
                let Value::Array(mut rows) = access(Request::List)? else {
                    return Err("storage");
                };
                let name = |row: &Value| row["summary"].as_str().unwrap_or_default().to_lowercase();
                if !query.is_empty() {
                    rows.retain(|row| name(row).contains(&query));
                }
                match sort {
                    Sort::Recent => (),
                    Sort::Oldest => rows.reverse(),
                    Sort::Title => rows.sort_by_cached_key(name),
                }
                let total = rows.len();
                let items: Vec<_> = rows.into_iter().skip(offset).take(limit).collect();
                Ok(json!({"items":items,"total":total}))
            }
            Get { key } => access(Request::Get { key }),
            Create { summary, value } => create(summary, value),
            Update {
                key,
                revision,
                summary,
                value,
            } => access(Request::Put {
                key,
                revision: Some(revision),
                summary: title(summary)?,
                value,
            }),
            Delete { key, revision } => access(Request::Delete { key, revision }),
            Rename {
                key,
                revision,
                summary,
            }
            | Duplicate {
                key,
                revision,
                summary,
            } => {
                let mut row = access(Request::Get { key: key.clone() })?;
                if row["revision"] != revision {
                    return Err("conflict");
                }
                let Value::String(value) = row["value"].take() else {
                    return Err("storage");
                };
                if duplicate {
                    return create(summary, value);
                }
                // The underlying compare-and-set also protects the interval after reading.
                access(Request::Put {
                    key,
                    revision: Some(revision),
                    summary: title(summary)?,
                    value,
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::Crypto;
    use std::sync::Arc;
    fn database(dir: &tempfile::TempDir) -> Database {
        Database::new(
            dir.path().join("data"),
            Arc::new(Crypto::new(dir.path().join("test.key"))),
        )
        .unwrap()
    }
    #[test]
    fn list_is_scoped_sorted_and_paged_without_documents() {
        let dir = tempfile::tempdir().unwrap();
        let db = database(&dir);
        for (scope, title) in [("a", "Zoo"), ("a", "ALPHA"), ("a", "Beta"), ("b", "Alpha")] {
            db.collection(
                scope,
                CollectionRequest::Create {
                    summary: title.into(),
                    value: "private".into(),
                },
            )
            .unwrap();
        }
        let page = |query: &str, sort, offset, limit| {
            db.collection(
                "a",
                CollectionRequest::List {
                    query: query.into(),
                    sort,
                    offset,
                    limit,
                },
            )
        };
        let first = page("a", Sort::Title, 0, 1).unwrap();
        assert_eq!(first["total"], 2);
        assert_eq!(first["items"][0]["summary"], "ALPHA");
        assert!(first["items"][0].get("value").is_none());
        assert_eq!(
            page("A", Sort::Title, 1, 1).unwrap()["items"][0]["summary"],
            "Beta"
        );
        assert_eq!(
            page("", Sort::Oldest, 0, 1).unwrap()["items"][0]["summary"],
            "Zoo"
        );
        assert_eq!(
            page("", Sort::Recent, 0, 1).unwrap()["items"][0]["summary"],
            "Beta"
        );
        assert_eq!(page("", Sort::Recent, 3, 1).unwrap()["items"], json!([]));
        assert_eq!(page("", Sort::Recent, 0, 101), Err("page"));
        assert!(serde_json::from_value::<CollectionRequest>(
            json!({"op":"get","key":"one","plugin":"b"})
        )
        .is_err());
    }

    #[test]
    fn rename_copy_and_delete_require_the_reviewed_revision() {
        let dir = tempfile::tempdir().unwrap();
        let db = database(&dir);
        let run = |req| db.collection("a", req);
        use CollectionRequest::*;
        let first = run(Create {
            summary: "First".into(),
            value: "body".into(),
        })
        .unwrap();
        let key = first["key"].as_str().unwrap().to_string();
        let revision = first["revision"].as_str().unwrap().to_string();
        let next = run(Rename {
            key: key.clone(),
            revision: revision.clone(),
            summary: "Second".into(),
        })
        .unwrap();
        assert_eq!(run(Get { key: key.clone() }).unwrap()["value"], "body");
        assert_eq!(
            run(Duplicate {
                key: key.clone(),
                revision: revision.clone(),
                summary: "Copy".into()
            }),
            Err("conflict")
        );
        assert_eq!(
            run(Delete {
                key: key.clone(),
                revision
            }),
            Err("conflict")
        );
        let revision = next["revision"].as_str().unwrap().to_string();
        let copy = run(Duplicate {
            key: key.clone(),
            revision: revision.clone(),
            summary: "Copy".into(),
        })
        .unwrap();
        let updated = run(Update {
            key: key.clone(),
            revision,
            summary: "Edited".into(),
            value: "edited".into(),
        })
        .unwrap();
        run(Delete {
            key: key.clone(),
            revision: updated["revision"].as_str().unwrap().into(),
        })
        .unwrap();
        assert_eq!(run(Get { key }), Err("missing"));
        assert_eq!(
            run(Get {
                key: copy["key"].as_str().unwrap().into()
            })
            .unwrap()["value"],
            "body"
        );
    }
}
