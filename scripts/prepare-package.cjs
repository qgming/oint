module.exports = async ({ packager }) => {
  const { releaseNotes } = await import("./release-notes.mjs");
  packager.config.releaseInfo = {
    releaseNotes: releaseNotes(`v${packager.appInfo.version}`),
  };
};
