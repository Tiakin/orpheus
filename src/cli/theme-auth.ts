import * as p from "@clack/prompts";
import { ThemeAuthenticationError } from "../core/theme-manager";

export async function withThemeAuthentication<T>(theme: string, operation: (token?: string) => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof ThemeAuthenticationError)) throw error;
    if (!process.stdin.isTTY) throw new Error(`${error.message} Run this command in a terminal to enter a GitHub token.`);
    p.log.warning(error.message);
    const token = await p.password({ message: `GitHub token for ${theme} (saved in your system credential store)` });
    if (p.isCancel(token)) throw new Error("Theme authentication cancelled.");
    if (!token.trim()) throw new Error("A GitHub token is required.");
    return operation(token.trim());
  }
}
