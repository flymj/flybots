# Flybots iOS → TestFlight 上传流程

状态（2026-12-28 首次上传完成后）：**首次真实上传已成功**——build `1.0 (202612280753)`，`processingState=VALID`，出口合规已答（豁免），内部测试组 `Flybots Internal` 已建并绑定该 build；剩余步骤只有添加测试员（见「首次上传记录」）。本文档不影响 macOS 打包（`scripts/package.ts`）与 website 发布。

## Bundle ID 决策（用户已定，2026-12-28）

TestFlight 上传采用付费团队 **77893PT2RV** 名下已有的 **`com.flyfamily.flybots`**，不做 `family.fly.flybots` 的团队转移。

- 脚本默认 `bundleId=com.flyfamily.flybots`，archive 阶段把 `project.pbxproj` 中主 App target 的 `PRODUCT_BUNDLE_IDENTIFIER` 同步为目标 ID（实测命令行全局注入会连带覆盖 Pods framework 的 `org.cocoapods.*` 标识，导致 export 报 "framework does not support provisioning profiles"，故必须写入工程而非命令行）。`capacitor.config.ts` 不动。可用 `FLYBOTS_IOS_BUNDLE_ID` 覆盖。
- export 阶段会读取最新 `.xcarchive`（按 mtime）内 app 的实际 `CFBundleIdentifier`，与目标不一致（如旧 archive）直接拒绝，要求重跑 archive。
- provisioning 要求：团队 77893PT2RV 的 App Store 分发 profile 覆盖 `com.flyfamily.flybots`，且 App ID 已开启 Push Notifications（Release entitlements 带 `aps-environment=production`）。**本账号无 cloud-managed distribution 权限，`-allowProvisioningUpdates` 自动签名不可用**；实际路径是用 ASC API `POST /v1/profiles`（`IOS_APP_STORE`，绑定 bundleId 资源与既有 Distribution 证书）创建免费 profile 并安装到 `~/Library/MobileDevice/Provisioning Profiles/`，export 用 manual 签名（`signingCertificate=Apple Distribution` + `provisioningProfiles` 字典指向 `Flybots iOS AppStore`，profile 资源 `S3FMY2T4U4`，有效期至 2027-12-28）。
- ASC app record 要求：上传前必须先跑 `bun scripts/testflight.ts asc` 核实 `com.flyfamily.flybots` 在该 API key 所属团队下是否已有 app record。若没有，创建步骤：
  1. 确认 developer.apple.com（团队 77893PT2RV）> Identifiers 中 `com.flyfamily.flybots` 存在且勾选 Push Notifications（本机已有其 development profile，App ID 应已注册）。
  2. appstoreconnect.apple.com > Apps > +（New App）：平台 iOS，Bundle ID 选 `com.flyfamily.flybots`，填名称、主要语言、SKU（如 `flybots-ios`）。
  3. 重跑 `asc` 确认 record 可见后再 `upload`。
- 副作用提示：Bundle ID 变更使设备 Keychain 数据按新前缀隔离（`family.fly.flybots` 的既有本地数据不会自动迁移）；仅影响 TestFlight 分发产物，开发构建仍用工程默认 ID。

## 工程现状

- iOS 宿主：Capacitor 8.6.2，`ios/App/App.xcworkspace`，scheme/target `App`。
- Bundle ID：`capacitor.config.ts` 仍为 `family.fly.flybots`；`project.pbxproj` 已由脚本同步为 `com.flyfamily.flybots`（未提交的工作区改动），见上节决策。
- 版本：`MARKETING_VERSION=1.0`，`CURRENT_PROJECT_VERSION=1`；上传脚本用时间戳 build 号覆盖，不改工程文件。
- 部署目标 iOS 17.0；签名 Automatic，工程内未写 `DEVELOPMENT_TEAM`（由脚本命令行注入）。
- Release entitlements 带 `aps-environment=production`：分发要求 App ID 在开发者后台开启 Push Notifications，且由付费团队持有。
- Web 资产：`bun scripts/mobile-build.ts`（= `bun run mobile:build`）构建 `dist/mobile` 并 `cap sync ios`。

## 一键流程

```bash
bun scripts/testflight.ts preflight   # 磁盘 / 工具链 / 凭证体检，只读
bun scripts/testflight.ts asc         # 只读查询 ASC app record 与最近 build 状态
bun scripts/testflight.ts archive     # mobile 构建+sync → Release archive（需 FLYBOTS_TEAM_ID；注入 com.flyfamily.flybots）
bun scripts/testflight.ts archive --no-sign   # 无签名 dry-run，仅验证编译链
bun scripts/testflight.ts export      # app-store-connect 导出 .ipa（需 Distribution 证书）
bun scripts/testflight.ts upload      # xcrun altool --upload-app（需 ASC API key）
bun scripts/testflight.ts status      # 查询 ASC build processingState 是否 VALID
bun scripts/testflight.ts all         # 以上串联
```

产物在 `ios/App/output/testflight/`（`ios/.gitignore` 已忽略 `App/output`），不进入 release/ 或 website/。每次构建前脚本强制 `df` 检查，剩余空间低于 `FLYBOTS_MIN_FREE_GIB`（默认 3 GiB）直接拒绝构建。

## 配置

环境变量，或写在仓库根 `.testflight.env`（**含密钥路径等敏感配置，不要提交**；`.p8` 本体建议放 `~/.appstoreconnect/private_keys/`）：

```bash
FLYBOTS_ASC_KEY_ID=XXXXXXXXXX          # ASC API Key ID
FLYBOTS_ASC_ISSUER_ID=xxxxxxxx-....    # ASC Issuer ID
FLYBOTS_ASC_KEY_PATH=~/.appstoreconnect/private_keys/AuthKey_XXXXXXXXXX.p8
FLYBOTS_TEAM_ID=77893PT2RV             # 持有 App ID 的付费团队
# 可选：FLYBOTS_IOS_BUNDLE_ID（默认 com.flyfamily.flybots）/ FLYBOTS_BUILD_NUMBER / FLYBOTS_MARKETING_VERSION
```

## 首次上传记录（2026-12-28 实测）

- 凭证：钥匙串 `Apple Distribution: JUN MAO (77893PT2RV)`（ASC 证书资源 `GS28Q8SRG3`）；ASC API key `37VTLVSUTS`；app record `Flybots`（bundle `com.flyfamily.flybots`，bundleId 资源 `BBRPUT2477`，PUSH_NOTIFICATIONS 已启用）。
- archive：`Flybots-1.0-202612280753.xcarchive`（主 App `com.flyfamily.flybots`，Pods framework 保留 `org.cocoapods.*`）。
- export：manual 签名 `EXPORT SUCCEEDED`；upload：altool `UPLOAD SUCCEEDED`，Delivery UUID `b14fab21-6da9-455b-a99d-5a51dcf6fede`。
- ASC：`processingState=VALID`；`usesNonExemptEncryption=false`（API PATCH，App 仅 HTTPS 标准加密属豁免）；内部测试组 `Flybots Internal`（`isInternalGroup=true`）已创建并绑定该 build（API 完成）。
- **剩余用户操作（ASC 网页）**：appstoreconnect.apple.com > Apps > Flybots > TestFlight > Internal Testing > `Flybots Internal` > Testers 旁的「+」，从团队成员（Users and Access 中已有用户）勾选添加；被添加者会收到 TestFlight 邀请邮件，在 iPhone 的 TestFlight App 中接受即可安装。内部测试无需 App Review。

## 凭证缺口（首次建立时实测，2026-12-28；现已全部补齐，留作重建参考）

| 缺口 | 现状 | 需要用户在哪里提供 |
| --- | --- | --- |
| Apple Distribution 证书 | 钥匙串只有 Apple Development（个人团队 2SX74GLBDA、付费团队 77893PT2RV）与 Developer ID Application（仅 macOS 用）。**无 Apple Distribution。** | developer.apple.com > Certificates 创建 Apple Distribution（团队 77893PT2RV），CSR 用本机钥匙串访问生成，双击导入 login 钥匙串；或在 Xcode > Settings > Accounts 登录该付费团队 Apple ID 后让 Xcode 托管生成 |
| App Store 分发 provisioning profile | 本机仅两个 development profile（`family.fly.flybots`@2SX74GLBDA、`com.flyfamily.flybots`@77893PT2RV），都不能用于 app-store 导出 | 有了 Distribution 证书后 `xcodebuild -allowProvisioningUpdates` + ASC API key 可为 `com.flyfamily.flybots` 自动创建；无需手动下载 |
| ASC API key (.p8) | 本机未找到任何 .p8，也没有 altool/fastlane/Transporter 已存凭证 | appstoreconnect.apple.com > Users and Access > Integrations > App Store Connect API 生成 Team Key（App Manager 权限），下载 `AuthKey_<id>.p8`（只能下载一次），记录 Key ID 与 Issuer ID，放入 `~/.appstoreconnect/private_keys/` |
| ASC app record | 无凭证无法查询，存在性未知 | 拿到 API key 后先跑 `bun scripts/testflight.ts asc` 核实 `com.flyfamily.flybots`；若无 record，按「Bundle ID 决策」一节的创建步骤在 App Store Connect > Apps > +（New App）创建 |
| Push Notifications capability | Release entitlements 要求 production APNs | 开发者后台给 `com.flyfamily.flybots`（团队 77893PT2RV）勾选 Push Notifications（TestFlight 不强制 APNs key，但 entitlement 必须与 profile 匹配） |
| 内部测试组 | 未建立 | ASC > TestFlight > Internal Testing 建组（最多 100 名团队成员），build VALID 后加入组；首次 build 需回答出口合规（App 仅用 HTTPS/标准加密，通常选豁免） |

## 已知注意事项

- Bundle ID 归属：已决策改用付费团队 77893PT2RV 的 `com.flyfamily.flybots`（见「Bundle ID 决策」一节），不转移 `family.fly.flybots`（其 profile 属个人免费团队 2SX74GLBDA，免费团队不能上 TestFlight）。
- 旧产物注意：Bundle ID 决策前的 `.xcarchive`（`family.fly.flybots`）以及命令行全局注入时期的产物（Pods framework 标识被误覆盖）都不可用于 export；`output/testflight/` 下仅 `Flybots-1.0-202612280753.xcarchive` 是有效产物，其余可在用户确认后清理。
- `FlybotsRelayURL` 目前为空：通知功能在 TestFlight 包中会如实报告不可用，符合工程「不伪造端点」约定；启用需另行配置 relay HTTPS 域名。
- build 号默认时间戳（YYYYMMDDHHMM），严格递增，满足 ASC 对同一版本 build 号唯一的要求。
- altool 上传接受 ≠ TestFlight 可见：ASC 处理需要几分钟到半小时，用 `status` 阶段确认 `processingState=VALID`，处理失败会发邮件到账号邮箱。
- 磁盘紧张时期：脚本拒绝在低于阈值时构建；`ios/App/output/testflight/DerivedData` 与旧 `.xcarchive` 可在用户确认后清理。