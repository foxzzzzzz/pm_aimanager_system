import { syncTabBarBadges } from "./services/tab-badges";
import { initAppVersion } from "./services/app-version";

App({
  globalData: {
    currentProjectId: "",
  },
  onLaunch() {
    initAppVersion();
  },
  onShow() {
    void syncTabBarBadges();
  },
});
