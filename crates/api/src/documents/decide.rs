use browser_contract::{WATCHLISTS_CELL_LIST_VERSION, is_legacy_watchlist_merge};
use contract::documents::{DOCUMENT_ID_BYTES, DRAWING_ITEM_BYTES, DocumentKind, DrawingOp, MAX_DRAWING_ITEMS, MAX_DRAWING_OPS};
use serde_json::{Map, Value};

#[derive(Debug, Clone, PartialEq)]
pub struct DocumentRow {
    pub version: i64,
    pub deleted: bool,
    pub body: Option<Value>,
    pub size: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DocumentMeta {
    pub version: i64,
    pub deleted: bool,
    pub size: usize,
}

impl DocumentMeta {
    pub fn as_row_without_body(self) -> DocumentRow {
        DocumentRow { version: self.version, deleted: self.deleted, body: None, size: self.size }
    }
}

pub fn needs_current_body(kind: DocumentKind, current: Option<DocumentMeta>, mutation: &Mutation) -> bool {
    let Some(meta) = current else { return false };
    if meta.deleted {
        return false;
    }
    match mutation {
        Mutation::Patch { base_version, ops } => kind == DocumentKind::Drawings && !ops.is_empty() && ops.len() <= MAX_DRAWING_OPS && base_version.is_none_or(|base| base == meta.version),
        Mutation::Put { read_version, body } => {
            kind == DocumentKind::Watchlists
                && *read_version == meta.version
                && incoming_watchlist_shape(body).is_some_and(|(lists, version)| lists == 1 && version.unwrap_or(0) < WATCHLISTS_CELL_LIST_VERSION)
        }
        Mutation::Delete { .. } => false,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Mutation {
    Put { read_version: i64, body: Value },
    Delete { read_version: i64 },
    Patch { base_version: Option<i64>, ops: Vec<DrawingOp> },
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    Write(DocumentRow),
    Conflict,
    NotFound,
    Invalid(&'static str),
}

fn encoded_size(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(usize::MAX, |bytes| bytes.len())
}

fn valid_item_id(id: &str) -> bool {
    DOCUMENT_ID_BYTES.contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn drawing_items(body: &Value) -> Result<&Map<String, Value>, &'static str> {
    let object = body.as_object().filter(|object| object.len() == 1).ok_or("드로잉 문서는 {items: {...}} 하나만 담습니다")?;
    let items = object.get("items").and_then(Value::as_object).ok_or("드로잉 문서는 {items: {...}} 하나만 담습니다")?;
    if items.len() > MAX_DRAWING_ITEMS {
        return Err("드로잉 항목이 너무 많습니다");
    }
    for (id, item) in items {
        if !valid_item_id(id) {
            return Err("드로잉 항목 id 형식이 맞지 않습니다");
        }
        if encoded_size(item) > DRAWING_ITEM_BYTES {
            return Err("드로잉 항목 하나가 너무 큽니다");
        }
    }
    Ok(items)
}

fn checked_body(kind: DocumentKind, body: Value) -> Result<(Value, usize), &'static str> {
    if kind == DocumentKind::Drawings {
        drawing_items(&body)?;
    }
    let size = encoded_size(&body);
    if size > kind.body_limit() {
        return Err("문서 본문이 너무 큽니다");
    }
    Ok((body, size))
}

pub fn recreated_above(mut row: DocumentRow, purged_through_seq: i64) -> DocumentRow {
    row.version = row.version.max(purged_through_seq.saturating_add(1));
    row
}

fn live(current: Option<&DocumentRow>) -> Option<&DocumentRow> {
    current.filter(|row| !row.deleted)
}

fn incoming_watchlist_shape(body: &Value) -> Option<(usize, Option<u8>)> {
    let lists = body.get("lists").and_then(Value::as_array)?.len();
    let version = body.get("version").and_then(Value::as_u64).and_then(|v| u8::try_from(v).ok());
    Some((lists, version))
}

fn is_legacy_watchlist_merge_json(current: Option<&DocumentRow>, body: &Value) -> bool {
    let Some(stored_lists) = live(current).and_then(|row| row.body.as_ref()).and_then(|b| b.get("lists")).and_then(Value::as_array).map(Vec::len) else {
        return false;
    };
    let Some((incoming_lists, incoming_version)) = incoming_watchlist_shape(body) else {
        return false;
    };
    is_legacy_watchlist_merge(stored_lists, incoming_lists, incoming_version)
}

pub fn decide(kind: DocumentKind, current: Option<&DocumentRow>, mutation: Mutation) -> Decision {
    let current_version = current.map_or(0, |row| row.version);
    let next = |body: Value| match checked_body(kind, body) {
        Ok((body, size)) => Decision::Write(DocumentRow { version: current_version + 1, deleted: false, body: Some(body), size }),
        Err(reason) => Decision::Invalid(reason),
    };
    match mutation {
        Mutation::Put { read_version, .. } | Mutation::Delete { read_version } if read_version != current_version => Decision::Conflict,
        Mutation::Put { body, .. } if kind == DocumentKind::Watchlists && is_legacy_watchlist_merge_json(current, &body) => {
            Decision::Invalid("옛 화면에서 여러 관심종목 목록을 하나로 합칠 수 없습니다. 새로 고침해 주세요")
        }
        Mutation::Put { body, .. } => next(body),
        Mutation::Delete { .. } => match live(current) {
            Some(_) => Decision::Write(DocumentRow { version: current_version + 1, deleted: true, body: None, size: 0 }),
            None => Decision::NotFound,
        },
        Mutation::Patch { .. } if kind != DocumentKind::Drawings => Decision::Invalid("항목 패치는 드로잉 문서에만 씁니다"),
        Mutation::Patch { ops, .. } if ops.is_empty() || ops.len() > MAX_DRAWING_OPS => Decision::Invalid("패치 연산 수가 맞지 않습니다"),
        Mutation::Patch { base_version: Some(base), .. } if base != current_version => Decision::Conflict,
        Mutation::Patch { ops, .. } => {
            let mut items = match live(current).and_then(|row| row.body.as_ref()).map(drawing_items) {
                Some(Ok(items)) => items.clone(),
                Some(Err(reason)) => return Decision::Invalid(reason),
                None => Map::new(),
            };
            for op in ops {
                if !valid_item_id(op.item_id()) {
                    return Decision::Invalid("드로잉 항목 id 형식이 맞지 않습니다");
                }
                match op {
                    DrawingOp::Put { item_id, item } => {
                        items.insert(item_id, item);
                    }
                    DrawingOp::Remove { item_id } => {
                        items.remove(&item_id);
                    }
                }
            }
            next(Value::Object(Map::from_iter([("items".to_owned(), Value::Object(items))])))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(version: i64, body: Option<Value>) -> DocumentRow {
        let size = body.as_ref().map_or(0, encoded_size);
        DocumentRow { version, deleted: body.is_none(), body, size }
    }

    fn put(item_id: &str, item: Value) -> DrawingOp {
        DrawingOp::Put { item_id: item_id.to_owned(), item }
    }

    #[test]
    fn writes_need_the_version_they_read() {
        let current = row(3, Some(json!({"a": 1})));
        assert_eq!(decide(DocumentKind::Settings, Some(&current), Mutation::Put { read_version: 2, body: json!({}) }), Decision::Conflict);
        assert_eq!(decide(DocumentKind::Settings, None, Mutation::Put { read_version: 1, body: json!({}) }), Decision::Conflict);
        let Decision::Write(written) = decide(DocumentKind::Settings, Some(&current), Mutation::Put { read_version: 3, body: json!({"a": 2}) }) else { panic!() };
        assert_eq!((written.version, written.deleted), (4, false));
        let Decision::Write(created) = decide(DocumentKind::Settings, None, Mutation::Put { read_version: 0, body: json!({}) }) else { panic!() };
        assert_eq!(created.version, 1);
    }

    #[test]
    fn a_recreated_document_starts_above_the_reclaimed_watermark() {
        let fresh = row(1, Some(json!({})));
        assert_eq!(recreated_above(fresh.clone(), 0).version, 1);
        assert_eq!(recreated_above(fresh.clone(), 7).version, 8);
        assert_eq!(recreated_above(row(9, Some(json!({}))), 3).version, 9);
    }

    #[test]
    fn deletes_leave_a_versioned_tombstone() {
        let current = row(2, Some(json!({})));
        let Decision::Write(tombstone) = decide(DocumentKind::Layouts, Some(&current), Mutation::Delete { read_version: 2 }) else { panic!() };
        assert_eq!((tombstone.version, tombstone.deleted, tombstone.body.clone()), (3, true, None));
        assert_eq!(decide(DocumentKind::Layouts, Some(&tombstone), Mutation::Delete { read_version: 3 }), Decision::NotFound);
        assert_eq!(decide(DocumentKind::Layouts, Some(&tombstone), Mutation::Put { read_version: 0, body: json!({}) }), Decision::Conflict);
        let Decision::Write(revived) = decide(DocumentKind::Layouts, Some(&tombstone), Mutation::Put { read_version: 3, body: json!({}) }) else { panic!() };
        assert_eq!(revived.version, 4);
    }

    #[test]
    fn drawing_patches_merge_items_without_a_base_and_check_a_given_base() {
        let current = row(5, Some(json!({"items": {"a": {"x": 1}, "b": {"x": 2}}})));
        let ops = vec![put("c", json!({"x": 3})), DrawingOp::Remove { item_id: "a".into() }, put("b", json!({"x": 9}))];
        let Decision::Write(patched) = decide(DocumentKind::Drawings, Some(&current), Mutation::Patch { base_version: None, ops: ops.clone() }) else { panic!() };
        assert_eq!(patched.body, Some(json!({"items": {"b": {"x": 9}, "c": {"x": 3}}})));
        assert_eq!(patched.version, 6);
        assert_eq!(decide(DocumentKind::Drawings, Some(&current), Mutation::Patch { base_version: Some(4), ops: ops.clone() }), Decision::Conflict);
        assert!(matches!(decide(DocumentKind::Drawings, Some(&current), Mutation::Patch { base_version: Some(5), ops }), Decision::Write(_)));
        let Decision::Write(first) = decide(DocumentKind::Drawings, None, Mutation::Patch { base_version: None, ops: vec![put("a", json!(1))] }) else { panic!() };
        assert_eq!((first.version, first.body), (1, Some(json!({"items": {"a": 1}}))));
    }

    #[test]
    fn drawing_limits_and_shapes_are_enforced() {
        let invalid = |mutation| matches!(decide(DocumentKind::Drawings, None, mutation), Decision::Invalid(_));
        assert!(invalid(Mutation::Patch { base_version: None, ops: vec![] }));
        assert!(invalid(Mutation::Patch { base_version: None, ops: vec![put("bad id", json!(1))] }));
        assert!(invalid(Mutation::Patch { base_version: None, ops: vec![put("a", json!("x".repeat(DRAWING_ITEM_BYTES)))] }));
        assert!(invalid(Mutation::Patch { base_version: None, ops: (0..=MAX_DRAWING_OPS).map(|i| put(&format!("i{i}"), json!(1))).collect() }));
        assert!(invalid(Mutation::Put { read_version: 0, body: json!({"items": {}, "extra": 1}) }));
        assert!(invalid(Mutation::Put { read_version: 0, body: json!([1]) }));
        let full: Map<String, Value> = (0..MAX_DRAWING_ITEMS).map(|i| (format!("i{i}"), json!(1))).collect();
        let current = row(1, Some(json!({"items": full})));
        assert!(matches!(decide(DocumentKind::Drawings, Some(&current), Mutation::Patch { base_version: None, ops: vec![put("one-more", json!(1))] }), Decision::Invalid(_)));
        assert!(matches!(decide(DocumentKind::Settings, None, Mutation::Patch { base_version: None, ops: vec![put("a", json!(1))] }), Decision::Invalid(_)));
        assert!(matches!(decide(DocumentKind::Settings, None, Mutation::Put { read_version: 0, body: json!("x".repeat(DocumentKind::Settings.body_limit())) }), Decision::Invalid(_)));
    }

    #[test]
    fn legacy_watchlist_merge_is_rejected_without_version() {
        let two = row(1, Some(json!({"lists": [{"id": "a"}, {"id": "b"}], "version": 3})));
        let meta = DocumentMeta { version: 1, deleted: false, size: two.size };

        let legacy = Mutation::Put { read_version: 1, body: json!({"lists": [{"id": "a"}]}) };
        assert!(needs_current_body(DocumentKind::Watchlists, Some(meta), &legacy));
        assert!(matches!(decide(DocumentKind::Watchlists, Some(&two), legacy), Decision::Invalid(_)));

        let versioned = Mutation::Put { read_version: 1, body: json!({"lists": [{"id": "a"}], "version": 3}) };
        assert!(!needs_current_body(DocumentKind::Watchlists, Some(meta), &versioned));
        assert!(matches!(decide(DocumentKind::Watchlists, Some(&two), versioned), Decision::Write(_)));

        let non_array = Mutation::Put { read_version: 1, body: json!({"owner": "alice"}) };
        assert!(!needs_current_body(DocumentKind::Watchlists, Some(meta), &non_array));
        assert!(matches!(decide(DocumentKind::Watchlists, Some(&two), non_array), Decision::Write(_)));

        let non_watchlist = Mutation::Put { read_version: 1, body: json!({"lists": [{"id": "a"}]}) };
        assert!(!needs_current_body(DocumentKind::Settings, Some(meta), &non_watchlist));
        assert!(matches!(decide(DocumentKind::Settings, Some(&two), non_watchlist), Decision::Write(_)));
    }
}
