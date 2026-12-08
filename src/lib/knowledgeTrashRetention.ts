export const DEFAULT_KNOWLEDGE_TRASH_RETENTION_DAYS = 30;
export const MIN_KNOWLEDGE_TRASH_RETENTION_DAYS = 1;
export const MAX_KNOWLEDGE_TRASH_RETENTION_DAYS = 365;

export function parseKnowledgeTrashRetentionDays(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const days = Number(value);
  return days >= MIN_KNOWLEDGE_TRASH_RETENTION_DAYS && days <= MAX_KNOWLEDGE_TRASH_RETENTION_DAYS
    ? days
    : null;
}
