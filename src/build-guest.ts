// Build the review image in Docker, never during a review.
import { buildAssets, getDefaultBuildConfig } from "@earendil-works/gondolin";
import { localDaemon } from "@earendil-works/pi-env";

const config = getDefaultBuildConfig();
config.alpine!.rootfsPackages!.push("git", "ripgrep", "fd");
config.postBuild = { copy: [{ src: localDaemon(), dest: "/usr/bin/pi-env" }] };
await buildAssets(config, { outputDir: "guest" });
