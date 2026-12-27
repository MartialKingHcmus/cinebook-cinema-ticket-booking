import { startServer } from '../services/core-service/src/server.js';
import { createApp } from '../services/core-service/src/app.js';

if (process.env.CORE_PORT !== '15011' || !process.env.CORE_DATABASE_URL?.endsWith('@127.0.0.1:15441/cinebook_medicine_ui_test')) {
  throw new Error('Refusing to start preview outside its isolated database and port');
}
await startServer({
  createAppFn(options) {
    const app = createApp(options);
    const listen = app.listen.bind(app);
    app.listen = (port, ...args) => listen(port, '127.0.0.1', ...args);
    return app;
  },
});
