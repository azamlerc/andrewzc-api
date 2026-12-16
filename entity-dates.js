export const ENTITY_MODIFIED_FIELDS = { dateModified: true, updatedAt: true };

export function entityCreationDates(now = new Date()) {
  return { dateCreated: now, dateModified: now, updatedAt: now };
}
