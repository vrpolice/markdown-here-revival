export default {
  // Global options:
  verbose: true,
  // Command options:
  build: {
    overwriteDest: true,
    filename: "{name}-{version}.xpi",
  },
  sourceDir: "extension",
  ignoreFiles: [
    "**/test",
    "**/test/**",
    "locale_maker",
    "locale_maker/**",
    "_locales/**/description.txt",
    "_locales/**/markdown-here-image2.txt",
    "_locales/**/md-for-screenshot.md.txt",
    "_locales/**/screenshot-captions.txt",
    "experiments/**/README*.md",
    "experiments/**/manifest-snippet.json",
  ],
  run: {
    // must be in $PATH or a full path
    firefox: "thunderbird",
    // profile must exist or pass --profile-create-if-missing in the commandline
    // profile does not persist, use --keep-profile-changes to update it
    firefoxProfile: "./mdhr_test_profiles/testing_profile",
    devtools: true,
    args: ["--devtools"],
  },
}
