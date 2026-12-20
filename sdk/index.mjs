// The WitBox add-on SDK: everything an add-on imports.
//
//   import { connector, need, num, clip, defineAddon } from 'witbox-sdk';
//
// An add-on is one file, addon.mjs, whose default export describes it. It lives in <install>/addons/<id>/ (the ones
// that ship with WitBox) or in <data>/addons/<id>/ (the ones the owner of a server added), and is off until the owner
// switches it on under Settings → Add-ons. The server makes 'witbox-sdk' available to both folders by itself.
// The full guide: docs/SDK.md (and https://witbox.avitwil.io/sdk.html).
export { connector, makeApi, keyOf, permOf, need, num, clip } from '../server/wbconnector.mjs';
export { check } from './check.mjs';

/** The version of this SDK. An add-on may say which one it was written for: `sdk: '1'` in its description. */
export const SDK_VERSION = '1.0.0';

/**
 * A general add-on (anything that is not a connector): gives the description back as it is, after checking its shape,
 * so a mistake is reported when the file is loaded and not when a bot first needs it.
 *
 * def: {
 *   id          'my-addon'   small letters, digits and dashes, 2-32 characters; the folder's name
 *   name, nameEn, description, descriptionEn, version?, icon?
 *   fields?     [{ key, type: 'text' | 'secret' | 'toggle' | 'select', label, labelEn, hint?, hintEn?, default?, options?, group?, advanced? }]
 *               what the owner sets in the add-on's card; a 'secret' is kept encrypted and read with ctx.secret(key)
 *   groups?     [{ id, title, titleEn }]                      headings for the fields
 *   actions?    [{ name, label, labelEn, run(ctx, body) }]     buttons in the card; run returns { title?, text?, url?, code? }
 *   init?(ctx)                                                 once, when the add-on is first on (at server start, or when the owner switches it on)
 *   changed?(ctx, body)                                        after the owner changed a setting
 *   status?(ctx) → { lines: [{ ok, label, text }] }            the card's status lines
 *   tools?(ctx, turn, kit) → [kit.tool(name, description, shape, handler)]   tools every bot gets (name them <id>_…)
 *   prompt?(ctx, bot) → 'a line for the bot's instructions'
 * }
 * ctx: { id, enabled, settings, setSettings(patch), secret(key), hasSecret(key), dataDir, language(), log(...) }
 * kit: { tool, z (zod), txt(text), errOut(text), safe(handler), botDir, botFile(rel), pushBlock(block), setStatus(s), askUser(ask), conn }
 */
export function defineAddon(def) {
  // (imported lazily: check.mjs has no part in the server's start-up otherwise)
  return def;
}
