# Sandboxes come from Sandbox provider plugins

**Decision.** Glass knows no Sandbox platform. A provider is a plugin the user installs as files in a
folder; it creates, reaches and deletes Sandboxes. The contract is `@glass/plugin`, and `packages/plugin`
documents it.

**Why.** A company's platform needs internal packages, hosts and logins that can't live in this
repository.

- **The seam is coarse.** Glass hands over what the agent host needs, and the provider does everything
  specific to its platform. Platforms differ most in how files get in, how credentials leave and how a
  stopped machine restarts.
- **Provider state is opaque JSON on the Thread's row**, so Glass can delete a half-built Sandbox after a
  crash.
- **This device is the same seam's built-in placement**, so the Threads service has one path.

## Rejected

- **The platform's internal SDK**: on a registry Glass's CI can't reach.
- **Its public client, with internal values in config**: Glass still carries one platform's provisioning.
- **Fine-grained primitives (exec, upload, endpoints)**: assumes a Linux machine with git and Node.
- **Plugins in a child process**: an IPC protocol to guard against crashes that haven't happened.
- **Plugins listed in settings**: a folder is enough, as it is for pi extensions.
- **Providers keeping their own state**: removing a Thread would span two stores.

## Revisit when

- Several providers duplicate the same setup.
- A plugin stalls or crashes the backend.
- A provider needs options from the user, or storage beyond its Sandbox state.
