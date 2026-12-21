# Reporting Platform Frontend

React single-page application built with Vite and React Router.

## Development

```sh
npm install
npm run dev
```

Set `VITE_API_BASE_URL` in the repository root `.env` (copied from `.env.example`) to point the client at the backend API. Vite variables are public browser configuration; do not put secrets in them.

The starter routes are `/imports` and `/reports`. Both are placeholders for the import and reporting workflows described in [`../docs/architecture.md`](../docs/architecture.md).
