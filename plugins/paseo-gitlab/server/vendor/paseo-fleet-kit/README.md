# Vendored paseo-fleet-kit

A copy of `libs/paseo-fleet-kit/src`. Paseo installs a plugin from a Git subfolder without running
`npm install`, and it only bundles modules inside the plugin's `client/`, `server/` and `shared/`
folders, so the plugin cannot depend on the workspace package.

Edit `libs/paseo-fleet-kit/src`, then copy it here:

    cp -r libs/paseo-fleet-kit/src plugins/paseo-gitlab/server/vendor/paseo-fleet-kit/

`test-node/vendor.test.js` fails while the two copies differ.
