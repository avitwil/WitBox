// WitBox connector: Home Assistant (the address of the user's own Home Assistant and a long-lived access token).
import { connector, need, clip } from '../../server/wbconnector.mjs';

const st = (s) => ({ entity: s.entity_id, state: s.state, name: s.attributes?.friendly_name, unit: s.attributes?.unit_of_measurement, changed: s.last_changed });
const ident = (v, what) => { v = String(v || '').trim(); if (!/^[a-z0-9_]+$/.test(v)) throw new Error(`"${what}" is one word in small letters`); return v; };

export default connector({
  id: 'homeassistant', name: 'Home Assistant', nameEn: 'Home Assistant', icon: 'home',
  description: 'מצב המכשירים בבית והפעלה שלהם דרך Home Assistant שלכם.', descriptionEn: 'The state of the devices at home, and switching them, through your own Home Assistant.',
  fields: [
    { key: 'url', type: 'text', required: true, label: 'כתובת', labelEn: 'Address', hint: 'למשל http://homeassistant.local:8123 או כתובת ה-Tailscale שלו.', hintEn: 'For example http://homeassistant.local:8123, or its Tailscale address.' },
    { key: 'token', type: 'secret', label: 'אסימון גישה', labelEn: 'Access token', hint: 'Long-lived access token מהפרופיל שלכם ב-Home Assistant › Security.', hintEn: 'A long-lived access token from your Home Assistant profile → Security.' },
  ],
  base: (ctx) => String(ctx.settings.url || '').trim().replace(/\/+$/, ''),
  headers: (ctx) => ({ authorization: 'Bearer ' + ctx.secret('token') }),
  whoami: async (api) => (await api('/api/config')).location_name || 'Home Assistant',
  commands: {
    states: { mode: 'read', sig: 'states(domain?, search?)', help: 'the entities and their state (domain such as light, switch, sensor, climate; search: part of a name)', run: async (api, a) => { const d = a.domain ? ident(a.domain, 'domain') + '.' : '', q = String(a.search || '').toLowerCase(); return (await api('/api/states')).filter((s) => (!d || s.entity_id.startsWith(d)) && (!q || s.entity_id.includes(q) || String(s.attributes?.friendly_name || '').toLowerCase().includes(q))).slice(0, 150).map(st); } },
    state: { mode: 'read', sig: 'state(entity)', help: 'one entity with its attributes', run: async (api, a) => { const s = await api('/api/states/' + encodeURIComponent(need(a, 'entity'))); return { ...st(s), attributes: Object.fromEntries(Object.entries(s.attributes || {}).slice(0, 40).map(([k, v]) => [k, typeof v === 'string' ? clip(v, 200) : v])) }; } },
    call: { mode: 'write', sig: 'call(domain, service, entity, data?)', help: 'call a service on an entity, e.g. light / turn_on / light.kitchen, with data such as {"brightness_pct":40}', verb: 'operate a device', item: (a) => `${a.domain}.${a.service} → ${a.entity}${a.data ? ' ' + clip(JSON.stringify(a.data), 120) : ''}`, run: async (api, a) => { const r = await api(`/api/services/${ident(a.domain, 'domain')}/${ident(a.service, 'service')}`, { method: 'POST', json: { ...(a.data && typeof a.data === 'object' && !Array.isArray(a.data) ? a.data : {}), entity_id: need(a, 'entity') } }); return { done: true, changed: (Array.isArray(r) ? r : []).slice(0, 20).map(st) }; } },
  },
});
