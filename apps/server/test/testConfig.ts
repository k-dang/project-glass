import { ConfigProvider, Layer } from "effect"
import { ServerConfig } from "../src/ServerConfig"

export const testConfig = (env: Readonly<Record<string, string>>) =>
  ServerConfig.layer.pipe(
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnvRecord({ GLASS_PORT: "0", ...env })),
    ),
  )
