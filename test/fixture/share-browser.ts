/**
 * For browser tests that run side by side (`{ concurrency }`): one warm Chrome for the file, with request
 * interception on for as long as it lives.
 *
 * Every guarded run installs a route on the shared context and lifts it when it ends. The first one in and
 * the last one out turn interception on and off in every open page, and a run that is loading its page at
 * that moment can lose its requests (seen: a capture with no exchanges). A route that stays keeps it on.
 *
 * With interception on, Chrome's cache is off and a tier-2 fetch is not shown the redirect it was answered
 * with: a test of either runs outside such a group, before this is called or after `closeBrowser()`.
 */
import { keepBrowserWarm, openBrowser } from "../../src/browser.js";
import { profileDir } from "../../src/heal.js";

export async function shareBrowser(): Promise<void> {
  keepBrowserWarm();
  const ctx = await openBrowser({ profileDir: profileDir() });
  await ctx.route("**/*", (route) => route.fallback());
}
