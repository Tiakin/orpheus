import { join } from "node:path";
import type { ElectrobunConfig } from "electrobun";
import { APP_IDENTIFIER, VERSION } from "./src/core/constants";

export default {
  app: {
    name: "Orpheus",
    identifier: APP_IDENTIFIER,
    version: VERSION,
  },
  build: {
    artifactFolder: join("build", "electrobun-artifacts"),
    mainProcess: "bun",
    bun: { entrypoint: "src/desktop/main.ts" },
    win: { icon: "src/desktop/icon.png" },
    linux: { icon: "src/desktop/icon.png" },
    views: { mainview: { entrypoint: "src/desktop/view.ts" } },
    copy: {
      "src/desktop/index.html": "views/mainview/index.html",
      "src/desktop/style.css": "views/mainview/style.css",
      "src/desktop/icon.png": "views/assets/icon.png",
      "node_modules/lucide/LICENSE": "views/mainview/licenses/lucide.txt",
    },
  },
  runtime: { exitOnLastWindowClosed: false },
} satisfies ElectrobunConfig;
