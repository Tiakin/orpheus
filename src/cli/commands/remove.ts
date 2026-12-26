import { defineCommand } from "citty";
import { removeTheme } from "../../core/theme-manager";
import { ui } from "../ui";

export const removeCommand = defineCommand({
  meta: {
    name: "remove",
    description: "Remove an installed theme",
  },
  args: {
    theme: {
      type: "positional",
      description: "Theme to remove (e.g., @user/theme-name)",
      required: true,
    },
  },
  async run({ args }) {
    try {
      await removeTheme(args.theme);
      ui.log.success(`Removed ${ui.dim(args.theme)}`);
    } catch (error) {
      ui.log.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  },
});
