import { defineCommand } from "citty";
import { loadConfig } from "../../core/config";
import { installTheme } from "../../core/theme-manager";
import { withThemeAuthentication } from "../theme-auth";
import { ui } from "../ui";

export const updateCommand = defineCommand({
  meta: {
    name: "update",
    description: "Update installed themes",
  },
  args: {
    theme: {
      type: "positional",
      description: "Theme to update (e.g., @user/theme-name) or leave empty for all",
      required: false,
    },
  },
  async run({ args }) {
    if (args.theme === "default") {
      ui.log.info("Default theme is built-in and cannot be updated");
      return;
    }
    const themes = args.theme ? [args.theme] : Object.keys(loadConfig().themes);
    if (!themes.length) {
      ui.log.info("No themes to update");
      return;
    }
    for (const theme of themes) {
      ui.spinner(`Updating ${ui.primary(theme)}...`);
      try {
        await withThemeAuthentication(theme, (token) => installTheme(theme, true, token));
        ui.log.success(`Updated ${ui.primary(theme)}`);
      } catch (error) {
        ui.log.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    }
  },
});
