# ws scrcpy enhanced

An enhanced version of [NetrisTV/ws-scrcpy](https://github.com/NetrisTV/ws-scrcpy). Adds notable features such as **audio support** and full-screen mode. Updates `scrcpy-server.jar` to a newer version (3.3.4), and makes phone-to-phone control more usable.

## What's New?

* **Audio casting is supported.**
* Full-screen mode is supported.
* Allows hiding the sidebar on the right. (May allow for a larger view area on mobile devices.)
* Added WebRTC support. (Only in ADB proxy mode. May have bugs; not recommended.)
* Optimized some UI logic.
* Updated `scrcpy-server.jar` to 3.3.4. (Its source code will be published sooner.)
* Allows file uploads of any format, to any destination directory.

## What's Fixed?

* Fixed an issue where "screen power mode controlling" was not working.
* Fixed an issue where controlling another phone from a phone was too blurry.

## Requirements

### iPhone Home Screen

Open the app in Safari, tap **Share → Add to Home Screen**, and add **WS scrcpy**.
The app includes a dedicated Apple touch icon, a web app manifest, and standalone display metadata.
After updating an existing installation, remove the old Home Screen shortcut and add it again to refresh its icon and name.
Device streaming still requires a connection to the server; offline operation is not provided.

### Browser and server

Browser must support the following technologies:
* WebSockets
* Media Source Extensions and h264 decoding;
* WebWorkers
* WebAssembly
* WebRTC (optional)

Server:
* Node.js v10+
* node-gyp ([installation](https://github.com/nodejs/node-gyp#installation))
* `adb` executable must be available in the PATH environment variable

Device:
* Android 5.0+ (API 21+)
* Enabled [adb debugging](https://developer.android.com/studio/command-line/adb.html#Enabling)
* On some devices, you also need to enable
[an additional option](https://github.com/Genymobile/scrcpy/issues/70#issuecomment-373286323)
to control it using keyboard and mouse.

## Build and Start

Make sure you have installed [node.js](https://nodejs.org/en/download/),
[node-gyp](https://github.com/nodejs/node-gyp) and
[build tools](https://github.com/nodejs/node-gyp#installation)
```shell
git clone https://github.com/Mel0nFish/ws-scrcpy-enhanced.git
cd ws-scrcpy-enhanced

npm install
npm start
```

## Supported features

### Android

#### Screen casting
The modified [version][fork] of [Genymobile/scrcpy][scrcpy] used to stream
H264-video, which then decoded by one of included decoders:

##### Mse Player

Based on [xevokk/h264-converter][xevokk/h264-converter].
HTML5 Video.<br>
Requires [Media Source API][MSE] and `video/mp4; codecs="avc1.42E01E"`
[support][isTypeSupported]. Creates mp4 containers from NALU, received from a
device, then feeds them to [MediaSource][MediaSource]. In theory, it can use
hardware acceleration.

##### Broadway Player

Based on [mbebenita/Broadway][broadway] and
[131/h264-live-player][h264-live-player].<br>
Software video-decoder compiled into wasm-module.
Requires [WebAssembly][wasm] and preferably [WebGL][webgl] support.

##### TinyH264 Player

Based on [udevbe/tinyh264][tinyh264].<br>
Software video-decoder compiled into wasm-module. A slightly updated version of
[mbebenita/Broadway][broadway].
Requires [WebAssembly][wasm], [WebWorkers][workers], [WebGL][webgl] support.

##### WebCodecs Player

Decoding is done by browser built-in (software/hardware) media decoder.
Requires [WebCodecs][webcodecs] support. At the moment, available only in
[Chromium](https://www.chromestatus.com/feature/5669293909868544) and derivatives.

#### Remote control
* Touch events (including multi-touch)
* Multi-touch emulation: <kbd>CTRL</kbd> to start with center at the center of
the screen, <kbd>SHIFT</kbd> + <kbd>CTRL</kbd> to start with center at the
current point
* Mouse wheel and touchpad vertical/horizontal scrolling
* Capturing keyboard events
* Injecting text (ASCII only)
* Copy to/from device clipboard
* Device "rotation"
* Audio casting supported

#### File push
Drag & drop a file to push it to the specified directory. You can
install it manually from the included [xtermjs/xterm.js][xterm.js] terminal
emulator (see below).

#### Remote shell
Control your device from `adb shell` in your browser.

#### Debug WebPages/WebView
[/docs/Devtools.md](/docs/Devtools.md)

#### File listing
* List files
* Upload files by drag & drop
* Download files

### iOS

***Experimental Feature***: *is not built by default*
(see [custom build](#custom-build))

#### Screen Casting

Requires [ws-qvh][ws-qvh] available in `PATH`.

#### MJPEG Server

Enable `USE_WDA_MJPEG_SERVER` in the build configuration file
(see [custom build](#custom-build)).

Alternative way to stream screen content. It does not
require additional software as `ws-qvh`, but may require more resources as each
frame encoded as jpeg image.

#### Remote control

To control device we use [appium/WebDriverAgent][WebDriverAgent].
Functionality limited to:
* Simple touch
* Scroll
* Home button click

Make sure you did properly [setup WebDriverAgent](https://appium.io/docs/en/drivers/ios-xcuitest-real-devices/).
WebDriverAgent project is located under `node_modules/appium-webdriveragent/`.

You might want to enable `AssistiveTouch` on your device: `Settings/General/Accessibility`.

## Custom Build

You can customize project before build by overriding the
[default configuration](/webpack/default.build.config.json) in
[build.config.override.json](/build.config.override.json):
* `INCLUDE_APPL` - include code for iOS device tracking and control
* `INCLUDE_GOOG` - include code for Android device tracking and control
* `INCLUDE_ADB_SHELL` - [remote shell](#remote-shell) for android devices
([xtermjs/xterm.js][xterm.js], [Tyriar/node-pty][node-pty])
* `INCLUDE_DEV_TOOLS` - [dev tools](#debug-webpageswebview) for web pages and
web views on android devices
* `INCLUDE_FILE_LISTING` - minimalistic [file management](#file-listing)
* `USE_BROADWAY` - include [Broadway Player](#broadway-player)
* `USE_H264_CONVERTER` - include [Mse Player](#mse-player)
* `USE_TINY_H264` - include [TinyH264 Player](#tinyh264-player)
* `USE_WEBCODECS` - include [WebCodecs Player](#webcodecs-player)
* `USE_WDA_MJPEG_SERVER` - configure WebDriverAgent to start MJPEG server
* `USE_QVH_SERVER` - include support for [ws-qvh][ws-qvh]
* `SCRCPY_LISTENS_ON_ALL_INTERFACES` - WebSocket server in `scrcpy-server.jar`
will listen for connections on all available interfaces. When `true`, it allows
connecting to device directly from a browser. Otherwise, the connection must be
established over adb.

## Run configuration

You can specify a path to a configuration file in `WS_SCRCPY_CONFIG`
environment variable.

Configuration file format: [Configuration.d.ts](/src/types/Configuration.d.ts).

Configuration file example: [config.example.yaml](/config.example.yaml).

## Known issues

* The server on the Android Emulator listens on the internal interface and not
available from the outside. Select `proxy over adb` from the interfaces list.
* TinyH264Player may fail to start, try to reload the page.
* MsePlayer reports too many dropped frames in quality statistics: needs
further investigation.
* On Safari file upload does not show progress (it works in one piece).
* WebRTC mode may have some problems, and may not work on all devices.
* Behavior of `scrcpy-server.jar` may become abnormal in some cases due to a large version gap.

## Security warning
Be advised and keep in mind:
* There is no encryption between browser and node.js server (you can [configure](#run-configuration) HTTPS).
* There is no encryption between browser and WebSocket server on android device.
* There is no authorization on any level.
* The modified version of scrcpy with integrated WebSocket server is listening
for connections on all network interfaces (see [custom build](#custom-build)).
* The modified version of scrcpy will keep running after the last client
disconnected.
* It allows file uploads of any format to any destination, which may result in file overwriting.

## Related projects
* [ws-scrcpy](https://github.com/NetrisTV/ws-scrcpy)
* [Genymobile/scrcpy][scrcpy]
* [xevokk/h264-converter][xevokk/h264-converter]
* [131/h264-live-player][h264-live-player]
* [mbebenita/Broadway][broadway]
* [DeviceFarmer/adbkit][adbkit]
* [xtermjs/xterm.js][xterm.js]
* [udevbe/tinyh264][tinyh264]
* [danielpaulus/quicktime_video_hack][qvh]

## scrcpy websocket fork

The modified scrcpy used by this enhanced version will be published sooner.
* [Prebuilt package](/vendor/Genymobile/scrcpy/scrcpy-server.jar)
And here is the original ws-scrcpy modified scrcpy(1.19) source code:
* [Source code][fork]

## Additional notes

This project is a modified version of [NetrisTV's ws-scrcpy](https://github.com/NetrisTV/ws-scrcpy) project. Some codes were written by AI tools.


[fork]: https://github.com/NetrisTV/scrcpy/tree/feature/websocket-v1.19.x

[scrcpy]: https://github.com/Genymobile/scrcpy
[xevokk/h264-converter]: https://github.com/xevokk/h264-converter
[h264-live-player]: https://github.com/131/h264-live-player
[broadway]: https://github.com/mbebenita/Broadway
[adbkit]: https://github.com/DeviceFarmer/adbkit
[xterm.js]: https://github.com/xtermjs/xterm.js
[tinyh264]: https://github.com/udevbe/tinyh264
[node-pty]: https://github.com/Tyriar/node-pty
[WebDriverAgent]: https://github.com/appium/WebDriverAgent
[qvh]: https://github.com/danielpaulus/quicktime_video_hack
[ws-qvh]: https://github.com/NetrisTV/ws-qvh

[MSE]: https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API
[isTypeSupported]: https://developer.mozilla.org/en-US/docs/Web/API/MediaSource/isTypeSupported
[MediaSource]: https://developer.mozilla.org/en-US/docs/Web/API/MediaSource
[wasm]: https://developer.mozilla.org/en-US/docs/WebAssembly
[webgl]: https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API
[workers]: https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API
[webcodecs]: https://w3c.github.io/webcodecs/

### Optional Keycloak authentication

See [Keycloak setup and device permissions](docs/keycloak.md) for optional login, administrator/user roles and per-user device access.

### Home Assistant

Add a `homeAssistant` block to the server configuration:

```yaml
homeAssistant:
  enabled: true
  url: http://homeassistant.local:8123
  token: "YOUR_LONG_LIVED_ACCESS_TOKEN"
  mappingsFile: ./data/home-assistant-mappings.json
```

Restart the server after changing the configuration. Keycloak authentication must be enabled.
After a successful connection, administrators see **Home Assistant** in the user menu.
The dialog associates application users with devices from the Home Assistant device registry that have `notify.*` entities;
users appear after their first login. Search for users/devices, select one device and save. Each device can be associated with only one user.
Empty selection removes the user's associations. Existing associations to missing devices
remain visible and can be removed. Associations are stored locally and do not change
Home Assistant permissions or scrcpy device access. The token is used only on the server.
If Home Assistant is unavailable or rejects the token, the menu entry is hidden;
opening the user menu retries the connection check.

The integration uses the [Home Assistant WebSocket API](https://developers.home-assistant.io/docs/api/websocket/).

File uploads from device sessions and the file manager also report progress to the
signed-in user's linked Home Assistant device. Browser progress is hidden after
Home Assistant accepts the Live Activity request and returns if reporting fails.
Home Assistant acceptance does not confirm that iOS displayed the activity.
The backend resolves the recipient from the saved mapping and checks access to the
scrcpy device; the client cannot select another user's notification recipient.
Unlinked users and disabled integrations skip push notifications.

Live Activities use the Companion app's `mobile_app` device notification action,
with `live_update`, a unique tag per upload, and a 0–100 progress bar. The Home
Assistant token must belong to an administrator because the backend uses the
WebSocket `execute_script` command to address the saved device ID directly.
The linked device must support Companion app push notifications. For iOS, enable
Live Activities in system settings and use iOS 17.2+ with Home Assistant Core
2026.7+. See the [Companion Live Activity documentation](https://companion.home-assistant.io/docs/notifications/live-activities/).

Intermediate updates are limited to once per 3 seconds on both client and server;
completion and errors are sent immediately, and the activity is dismissed after
10 seconds. Reporting failures do not interrupt uploads. Closing the device session
reports active uploads as failed; abandoned activities expire after 30 minutes
without progress. This tracking is in memory and does not survive a server restart.
