# Authentication and Role-Based Access Control

## Session and credentials

- `POST /api/auth/register` accepts `firstName`, `email`, and `password`, creates a regular `user`, and returns the safe profile (`id`, `firstName`, `email`, `role`). A submitted `role` is ignored. Passwords are hashed with bcryptjs at cost 12; passwords over 72 UTF-8 bytes are rejected to avoid bcrypt truncation.
- `POST /api/auth/login` returns `{ token, user }`. Unknown email and incorrect password both return `401 UNAUTHENTICATED` with the same message.
- `GET /api/auth/me` returns the current safe profile.
- Every other API operation requires `Authorization: Bearer <JWT>`. Tokens use HS256, include the user ID as `sub` and the role, and expire after `JWT_EXPIRES_IN` (default `1h`). The server reloads the account role for each protected request so authorization follows the current database role.
- Set a private `JWT_SECRET` in the backend environment. Never put it in a `VITE_` variable or commit a real secret.
- CORS allows the exact origin in `CORS_ORIGIN` (default `http://localhost:5173`) with `GET`, `POST`, `OPTIONS`, and the `Authorization` / `Content-Type` headers. The bearer-token API does not enable cookies or credentialed CORS.

## Roles and object access

| Operation | `user` | `admin` |
|---|---|---|
| Register/sign in and read own profile | Yes | Yes |
| Upload and list imports | Own imports | All imports; may filter by `userId` |
| Read import details, records, errors, reports, exports | Own data | Own and cross-user data, read-only |
| `GET /api/users` | `403 FORBIDDEN` | Read-only account list |

Import detail, record, and error routes first load the referenced job and check ownership. A regular user receives `404 NOT_FOUND` for both unknown and foreign job IDs. Role and ownership checks are enforced by the API; frontend route visibility is only a usability aid. No endpoint changes account roles or imported data.

The admin account must be provisioned outside public registration. User-list responses contain `id`, `firstName`, `email`, `role`, and `createdAt`; they never include `passwordHash`.

## SPA behavior

The React app provides `/login` and `/register`, verifies stored session tokens with `/api/auth/me`, and stores the bearer token in `sessionStorage` for the current browser session. Protected API calls use the shared `apiRequest` helper. Signing out clears the session token. Admin navigation links are hidden for regular users, while the API remains authoritative.

## Verification

The backend tests cover password hashing, safe response fields, role-elevation attempts, duplicate email, generic login failures, current profile, missing/malformed/expired/wrong-algorithm tokens, nonexistent accounts, admin-only user listing, admin import visibility, and regular-user ownership concealment. Import upload/history tests use signed bearer tokens instead of `X-Dev-User-Id`.

The current import-detail, records, errors, reports, and export controller bodies remain planned milestone placeholders; their routes require authentication, and the import detail/records/errors routes enforce job ownership before reaching those placeholders.
