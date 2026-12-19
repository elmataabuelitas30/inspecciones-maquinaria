const { createApp } = require('./src/app');
const port = process.env.PORT || 3000;
createApp().listen(port, '0.0.0.0', () => console.log(`Plataforma de inspecciones en http://localhost:${port}`));
