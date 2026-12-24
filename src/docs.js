import { Router } from 'express';
import { spec } from './openapi.js';

export const docsRouter = Router();
docsRouter.get('/openapi.json', (req, res) => res.json(spec));
docsRouter.get('/', (req, res) => res.type('html').send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Tomato Live API</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui.css"></head>
<body><div id="ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: '/docs/openapi.json', dom_id: '#ui' });</script></body></html>`));
