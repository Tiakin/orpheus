import { defineCommand } from "citty";
import { installTheme } from "../../core/theme-manager";
import { withThemeAuthentication } from "../theme-auth";
import { ui } from "../ui";

export const addCommand = defineCommand({
  meta: {
    name: "add",
    description: "Install a theme from GitHub",
  },
  args: {
    theme: {
      type: "positional",
      description: "Theme to install (e.g., @user/theme-name)",
      required: true,
    },
  },
  async run({ args }) {
    const theme = args.theme;
    ui.spinner(`Installing ${ui.primary(theme)}...`);
    try {
      await withThemeAuthentication(theme, (token) => installTheme(theme, false, token));
      ui.log.success(`Installed ${ui.primary(theme)}`);
      ui.log.info(`Use it: orpheus use ${theme}`);
    } catch (error) {
      ui.log.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  },
});
