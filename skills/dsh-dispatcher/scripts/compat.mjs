// Keep the desktop entry, sandbox and review hooks on a tested bundle.
export const desktopVersions = ['0.3.0-rc.4','0.3.0-rc.5'];
export const currentVersion = desktopVersions.at(-1);
export function compatible(version) {
  return desktopVersions.includes(version);
}
export function supportsNative(mode,version){
  return mode==='sandbox' || (version===2 && ['tiered','graded','supervised'].includes(mode)) ||
    (version===3 && mode==='tiered');
}
