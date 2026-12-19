const express = require('express'); // Vercel detecta este archivo como entrada porque importa express
void express;
const { createApp } = require('./src/create-app');
const app = createApp();
if (process.env.DEMO_SEED) require('./scripts/seed-demo')();   // solo demos (p. ej. Vercel: disco temporal)
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, '0.0.0.0', () => console.log(`Plataforma de inspecciones en http://localhost:${port}`));
}
module.exports = app;   // Vercel / pruebas
