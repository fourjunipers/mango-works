import type { Role } from "./roles";

/**
 * Who sees the reports: owners and managers only (Mark, 23 Dec 2026). The
 * one place in the app. It mirrors platform_private.report_roles() in the
 * database, which is the real rule: every read asks it again
 * (tests/db/report-screens.test.ts holds the two together).
 */
export const reportRoles: readonly Role[] = ["owner", "manager"];

export const canReport = (role: Role): boolean => reportRoles.includes(role);
