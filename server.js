import { createWatchApp } from "./src/app.js";
import { WATCH_CONFIG } from "./src/config.js";

const app = createWatchApp();

app.listen(WATCH_CONFIG.port, () => {
  console.log(`WATCH POC 서버가 http://localhost:${WATCH_CONFIG.port} 에서 실행 중입니다.`);
  console.log(`Ollama 엔드포인트: ${WATCH_CONFIG.ollamaBaseUrl}`);
  console.log(`모델: ${WATCH_CONFIG.modelName}`);
});
