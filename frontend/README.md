# Reporting Platform Frontend

React single-page application built with Vite and React Router.

## Development

```sh
npm install
npm run dev
```

Set `VITE_API_BASE_URL` in the repository root `.env` (copied from `.env.example`) to point the client at the backend API. Vite variables are public browser configuration; do not put secrets in them.

The authenticated `/reports` route calls the aggregate and streamed export APIs described in [`../docs/architecture.md`](../docs/architecture.md). Configure `VITE_API_BASE_URL` to match the backend's address and port (for example, `http://localhost:8080/api` when the backend runs on port 8080).
