# hou-scene-inspector Web App

Static, zero-backend browser workbench for `hou-scene-inspector`.

It runs the real `hou_scene_inspector` Python package locally inside the user's browser using **Pyodide (Python WebAssembly)** inside a dedicated Web Worker. Uploaded `.hip` files never leave the user's machine.

## Syncing the Python Bundle

Whenever you update `src/hou_scene_inspector/`, refresh the static bundle:

```powershell
uv run python web/sync_bundle.py
```

## Local Preview

Serve `web/public` over HTTP (required for Web Workers and `fetch`):

```powershell
uv run python -m http.server 8080 --directory web/public
```

Then open `http://localhost:8080`.

## Deploying to Firebase Hosting (Free Spark Plan)

1. Sign in to Firebase:
   ```powershell
   npx firebase-tools login
   ```
2. Create or select a Firebase project:
   ```powershell
   npx firebase-tools use --add
   ```
3. Sync the bundle and deploy:
   ```powershell
   uv run python web/sync_bundle.py
   npx firebase-tools deploy --only hosting
   ```
