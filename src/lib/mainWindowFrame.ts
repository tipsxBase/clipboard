export function mainWindowFrame(userAgent = navigator.userAgent) {
  if (/macintosh|mac os x/i.test(userAgent)) return 'mac-overlay';
  if (/windows/i.test(userAgent)) return 'windows-native';
  return 'custom';
}
