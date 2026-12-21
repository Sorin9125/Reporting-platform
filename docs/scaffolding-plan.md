# Repository and Scaffolding Plan

## Goal

Establish a clear Git-ready repository baseline, environment template, Express ESM application entry, and React/Vite single-page application with routing. Database connection work, synchronization routes, and starting an HTTP server are outside this scaffold.

## Repository workflow

- Keep generated dependencies, local environment files, build output, database files, and uploaded data ignored through the repository `.gitignore`.
- Keep dependency manifests and lockfiles committed so installs can be reproduced. React Router is present in both frontend files.
- Keep documentation and application code in the existing top-level `docs/`, `backend/`, and `frontend/` directories.

## Environment configuration

- Provide a root `.env.example` with local backend settings and the public Vite API base URL.
- Keep actual `.env` files ignored and out of version control.
- Mark browser-exposed `VITE_` values as public configuration, never secrets.

## Backend scaffold

- Use Node.js ES modules and preserve the existing routes, controllers, models, middleware, configuration, migration, and test directories.
- Export a configured Express app from `backend/app.js` so tests or a future runtime entry point can mount it.
- Do not call `listen()` or introduce a server-start script in this scaffold.
- Leave database initialization and synchronization routes outside this work.

## Frontend scaffold

- Keep React and Vite as the client stack and wrap the application with `BrowserRouter`.
- Replace the Vite demo screen with a responsive reporting workspace shell.
- Add placeholder `/imports` and `/reports` routes aligned with the architecture document.
- Leave data fetching and business workflows for their later implementation milestones.

## Review and follow-up

- Review the changed files and confirm the route and folder conventions match the project documentation.
- Build and lint the frontend, run the backend test suite, and confirm the Express app imports without opening a listening socket.
- Add later milestone work to the matching backend/frontend folders and record lasting architectural decisions in `docs/adr/`.
