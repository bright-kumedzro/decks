/* Who runs the service: ONLY the addresses in ADMIN_EMAILS (comma separated, compared trimmed and lowercased). There is no fallback: when it is unset or empty
   nobody is an admin. isAdmin(user) is the single question the rest of the code asks (today: the Pro list's Join button; the admin dashboard will reuse it);
   the address always comes from the signed-in account, never from a request. */
const norm = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const adminList = () => String(process.env.ADMIN_EMAILS || '').split(',').map(norm).filter(Boolean);
export const isAdmin = (user) => { const e = norm(user?.email); return !!e && adminList().includes(e); };
