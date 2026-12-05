/**
 * Pathly's iOS home screen widgets (WidgetKit, SwiftUI): a small one for one line at one stop and
 * a wide one with up to three rows, both with the rider's Pathling peeking over the top. The app
 * shares their rows and times through the app group (src/widgets/widgetBridge.ios.ts); the widget
 * refreshes them itself from the backend when tapped or when iOS reloads it.
 * Built by @bacons/apple-targets on prebuild (EAS builds run it).
 * @type {import('@bacons/apple-targets/app.plugin').ConfigFunction}
 */
module.exports = (config) => ({
  type: 'widget',
  name: 'PathlyWidget',
  displayName: 'Pathly',
  bundleIdentifier: '.widget',
  // Buttons that run code (Refresh) need iOS 17.
  deploymentTarget: '17.0',
  colors: {
    // The widget's own background, around the card the Pathling peeks over.
    $widgetBackground: { light: '#E6F0FA', dark: '#0E1622' },
    $accent: '#0B4F9C',
  },
  entitlements: {
    'com.apple.security.application-groups': config.ios.entitlements['com.apple.security.application-groups'],
  },
});
