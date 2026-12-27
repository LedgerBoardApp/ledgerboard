export function keyboardIsMac(navigator) {
  return /mac|iphone|ipad/i.test(navigator?.platform || navigator?.userAgentData?.platform || '');
}
