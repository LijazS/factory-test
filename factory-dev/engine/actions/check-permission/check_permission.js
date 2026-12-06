'use strict';
// Passes only when the actor can write to the repo (CONTRACTS.md section 9).

const ALLOWED = ['admin', 'maintain', 'write'];

function isAllowed(permission) {
  return ALLOWED.includes(permission);
}

async function main({ github, context, core }) {
  try {
    const actor = process.env.ACTOR;
    if (!actor) throw new Error('actor is required');
    let permission = 'none';
    try {
      const res = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: actor });
      permission = res.data.permission;
    } catch (e) {
      // 404 means the user is not a collaborator.
      if (e.status !== 404) throw e;
    }
    if (!isAllowed(permission)) {
      throw new Error(`${actor} has "${permission}" permission; admin, maintain or write is required`);
    }
    core.info(`${actor} has ${permission} permission`);
  } catch (e) {
    core.setFailed(e.message);
  }
}

module.exports = { ALLOWED, isAllowed, main };
