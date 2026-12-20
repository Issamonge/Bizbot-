/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai from "../ai.js";
import type * as apiKeys from "../apiKeys.js";
import type * as appdata from "../appdata.js";
import type * as appfunctionRunner from "../appfunctionRunner.js";
import type * as appfunctions from "../appfunctions.js";
import type * as artifacts from "../artifacts.js";
import type * as assets from "../assets.js";
import type * as auth from "../auth.js";
import type * as auth_emailOtp from "../auth/emailOtp.js";
import type * as authSettings from "../authSettings.js";
import type * as chats from "../chats.js";
import type * as customSkills from "../customSkills.js";
import type * as distFiles from "../distFiles.js";
import type * as embeddedB64 from "../embeddedB64.js";
import type * as errors from "../errors.js";
import type * as files from "../files.js";
import type * as http from "../http.js";
import type * as jobs from "../jobs.js";
import type * as memory from "../memory.js";
import type * as planCache from "../planCache.js";
import type * as projects from "../projects.js";
import type * as research from "../research.js";
import type * as sandbox from "../sandbox.js";
import type * as schedules from "../schedules.js";
import type * as users from "../users.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ai: typeof ai;
  apiKeys: typeof apiKeys;
  appdata: typeof appdata;
  appfunctionRunner: typeof appfunctionRunner;
  appfunctions: typeof appfunctions;
  artifacts: typeof artifacts;
  assets: typeof assets;
  auth: typeof auth;
  "auth/emailOtp": typeof auth_emailOtp;
  authSettings: typeof authSettings;
  chats: typeof chats;
  customSkills: typeof customSkills;
  distFiles: typeof distFiles;
  embeddedB64: typeof embeddedB64;
  errors: typeof errors;
  files: typeof files;
  http: typeof http;
  jobs: typeof jobs;
  memory: typeof memory;
  planCache: typeof planCache;
  projects: typeof projects;
  research: typeof research;
  sandbox: typeof sandbox;
  schedules: typeof schedules;
  users: typeof users;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  apiKeys: import("convex-api-keys/_generated/component.js").ComponentApi<"apiKeys">;
};
