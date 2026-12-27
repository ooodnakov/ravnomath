export const CLIENT_ERROR_KINDS = ['chunk', 'render', 'error', 'rejection'] as const;
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];

export const CLIENT_ERROR_AREAS = ['landing', 'lesson', 'assignment', 'board', 'teacher', 'admin', 'other'] as const;
export type ClientErrorArea = (typeof CLIENT_ERROR_AREAS)[number];
