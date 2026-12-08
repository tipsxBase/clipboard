-- Repair legacy rows before requiring every document to reference a group.
INSERT INTO knowledge_groups (name, created_at, updated_at, icon, sort_order)
SELECT '默认分组', datetime('now', 'localtime'), datetime('now', 'localtime'), 'folder',
       COALESCE((SELECT MAX(sort_order) + 1 FROM knowledge_groups), 0)
WHERE EXISTS (
    SELECT 1 FROM knowledge_items AS item
    WHERE NOT EXISTS (SELECT 1 FROM knowledge_groups WHERE id = item.knowledge_group_id)
)
AND NOT EXISTS (SELECT 1 FROM knowledge_groups WHERE name = '默认分组');

UPDATE knowledge_items
SET knowledge_group_id = (SELECT id FROM knowledge_groups WHERE name = '默认分组' ORDER BY id LIMIT 1)
WHERE NOT EXISTS (SELECT 1 FROM knowledge_groups WHERE id = knowledge_items.knowledge_group_id);

CREATE TRIGGER IF NOT EXISTS knowledge_items_require_group_on_insert
BEFORE INSERT ON knowledge_items
WHEN NOT EXISTS (SELECT 1 FROM knowledge_groups WHERE id = NEW.knowledge_group_id)
BEGIN
    SELECT RAISE(ABORT, 'knowledge_group_required');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_items_require_group_on_update
BEFORE UPDATE OF knowledge_group_id ON knowledge_items
WHEN NOT EXISTS (SELECT 1 FROM knowledge_groups WHERE id = NEW.knowledge_group_id)
BEGIN
    SELECT RAISE(ABORT, 'knowledge_group_required');
END;

CREATE TRIGGER IF NOT EXISTS knowledge_groups_prevent_delete_nonempty
BEFORE DELETE ON knowledge_groups
WHEN EXISTS (SELECT 1 FROM knowledge_items WHERE knowledge_group_id = OLD.id)
BEGIN
    SELECT RAISE(ABORT, 'knowledge_group_not_empty');
END;
