import base from './playwright.config';
export default { ...base, webServer: undefined, use: { ...base.use, launchOptions: { executablePath: '/opt/pw-browsers/chromium' } }, projects: base.projects?.filter((p) => p.name === 'mock').map((p) => ({ ...p, use: { ...p.use, launchOptions: { executablePath: '/opt/pw-browsers/chromium' } } })) };
