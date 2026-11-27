// The Capacitor iOS/iPadOS host (Task 5). The WebView loads only the packaged
// workspace in dist/mobile — never remote application code — and every QCA
// operation goes through the native FlybotsQca plugin (ios/App/App), which
// holds the PAT in the Keychain. Deployment target: iOS/iPadOS 17.0, so
// iPadOS 17.7.x devices are supported; @capacitor/ios 8.6.2 itself requires
// only iOS 15.0 (Capacitor.podspec / CapacitorCordova.podspec).
import type { CapacitorConfig } from "@capacitor/cli"

const config: CapacitorConfig = {
  appId: "family.fly.flybots",
  appName: "Flybots",
  webDir: "dist/mobile",
  ios: {
    // The workspace draws its own safe-area insets (viewport-fit=cover).
    contentInset: "never",
    allowsLinkPreview: false,
    // Matches the workspace's warm light surface (--qbg in qca.css).
    backgroundColor: "#f5f3ee",
    preferredContentMode: "mobile",
  },
  server: {
    // No `url`: the app is always served from the bundled assets.
    iosScheme: "capacitor",
  },
}

export default config