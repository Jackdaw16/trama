@AGENTS.md

# Solo para Claude

- Las normas del proyecto están en `AGENTS.md`, que también lee ChatGPT/Codex. Si aprendes algo que sirva a los dos, va allí.
- Ramas `claude/<tema>` y siempre pull request. No fusiones ni publiques sin que te lo pidan en esa conversación.
- En los entornos remotos de Claude, el proxy suele dejar hacer `git push` de ramas y usar la API REST (`gh api repos/<dueño>/trama/...`), pero no GraphQL: `gh pr` y `gh issue` pueden fallar aunque haya permisos. Las etiquetas y las Releases no se crean desde ahí.
- Lánzalo todo como un usuario normal: como `root`, Chromium no usa su sandbox y las E2E no valen. Si `chrome-sandbox` se queja, `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox`.
- Que haya una sesión de `gh` en el entorno no es permiso para usarla dentro de una prueba de Trama.
