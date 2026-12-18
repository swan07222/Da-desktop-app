# Studio update key: rotation

Offline updates (`studio-update-x.y.z.zip`) are signed with an Ed25519 key. The secret half stays on the build PC
(`Model3D/private/studio-signing/update-key.secret`, or the file named by `MODEL3D_UPDATE_KEY`) and never goes into the
tool or into git. The tool knows only public halves, in `addon/model3d_studio/update.py`:

- `TRUSTED = {key id: public key}`: every key an update may be signed with. `update.read()` accepts a signature by any of them.
- `PUBLIC_KEY`: the first key (id `2026-1`). Tools before 0.8.2 know only this one.

`build.py --update` looks up the id of the key it signs with in `TRUSTED` and writes it into `update.json` (`"key"`), with the
commit it was built from (`"commit"`). It refuses a key that `TRUSTED` does not list, refuses a tree with uncommitted
changes, and reads the finished ZIP back with `update.read()` before it counts as written.

## When to rotate

- The secret may have been seen by someone else, or copied off the build PC: at once.
- Otherwise, once a year, or when the build PC changes.

## How to rotate

A tool trusts only the keys in its own `update.py`, so a new key has to arrive in an update signed with a key the tool
already trusts. Tools are offline and are updated by hand, so give each step time to reach everyone.

1. **Make the new key** on the build PC, offline. Write 32 random bytes as hex into a new file next to the old one, for
   example `update-key-2027-1.secret` (`python -c "import secrets; print(secrets.token_hex(32))"`). Keep a second copy
   somewhere safe and offline. Never commit it, never put it in the tool folder, a chat or a ticket.
2. **Add its public half** to `TRUSTED` under a new id (`'2027-1'`). Get the public half with
   `signature.public_key(bytes.fromhex(secret))`. Keep the old key in `TRUSTED`.
3. **Release an update signed with the old key** (`MODEL3D_UPDATE_KEY` pointing at the old secret). Tools that install it
   now trust both keys.
4. **Wait** until every tool in use has that version. Older tools still accept only the old key.
5. **Sign from now on with the new key** (point `MODEL3D_UPDATE_KEY` at it, or replace `update-key.secret`).
6. **Retire the old key**: remove it from `TRUSTED` in a later update, once no tool in use is older than step 3. Destroy the
   old secret after that. If the old key leaked, remove it in the step 3 update already. Tools that have not installed that
   update are still open to the old key. Tell coordinators to hand out the new full tool to them.

`PUBLIC_KEY` must stay in the code while any tool before 0.8.2 is in use: those tools read only that name.
`tests/test_support.py` checks that the local secret matches it.

## Not done yet

The secret is plain hex on disk. Encrypting it at rest (for example with Windows DPAPI, so that only the build account on
the build PC can read it) needs a change to how `build.py` reads the key, and a one-time conversion of the key file. That
is a separate change, made on the build PC.
