# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0]

### Added

- `onBeforeShutdown` primary hook, awaited before the workers get the shutdown message

### Changed

- `shutdown()` returns a promise and ignores further calls once a shutdown is in progress

## [0.1.1]

### Fixed

- `require('cluster-supervisor')` from CommonJS failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`, since the
  `exports` map only had an `import` condition

## [0.1.0]

Initial release.
