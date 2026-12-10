'use strict';
// A small in-memory GitHub for the ladder and learnings tests: git objects, refs, contents, pulls, reviews. Not a general mock:
// it implements exactly the calls the engine code makes, and fails loudly on anything else.

const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
const unb64 = (t) => Buffer.from(t, 'base64').toString('utf8');

function fakeGithub({ owner = 'o', repo = 'factory', files = {}, prsByRepo = {}, reviews = {}, comments = {}, writers = [], defaultBranch = 'main' } = {}) {
  const st = { blobs: new Map(), commits: new Map(), refs: new Map(), pulls: [], comments: [], seq: 0, calls: [] };
  const sha = (p) => `${p}${(st.seq += 1)}`;
  const mkCommit = (tree, parents) => { const id = sha('c'); st.commits.set(id, { tree, parents }); return id; };
  st.refs.set(defaultBranch, mkCommit(new Map(Object.entries(files)), []));
  const full = `${owner}/${repo}`;
  const treeAt = (ref) => { const id = st.refs.get(ref) || (st.commits.has(ref) ? ref : null); return id ? st.commits.get(id).tree : null; };
  const nf = (what) => Object.assign(new Error(`Not Found: ${what}`), { status: 404 });
  const log = (name) => st.calls.push(name);

  const rest = {
    repos: {
      get: async () => ({ data: { default_branch: defaultBranch } }),
      getContent: async ({ path, ref }) => {
        const tree = treeAt(ref || defaultBranch);
        if (!tree) throw nf(ref);
        if (tree.has(path)) return { data: { type: 'file', encoding: 'base64', content: b64(tree.get(path)), path } };
        const kids = [...tree.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'));
        if (!kids.length) throw nf(path);
        return { data: kids.map((k) => ({ type: 'file', name: k.split('/').pop(), path: k })) };
      },
      getCollaboratorPermissionLevel: async ({ username }) => ({ data: writers.includes(username) ? { permission: 'write', role_name: 'write' } : { permission: 'read', role_name: 'read' } }),
    },
    git: {
      getRef: async ({ ref }) => { const id = st.refs.get(ref.replace(/^heads\//, '')); if (!id) throw nf(ref); return { data: { object: { sha: id } } }; },
      getCommit: async ({ commit_sha }) => { const c = st.commits.get(commit_sha); if (!c) throw nf(commit_sha); return { data: { tree: { sha: commit_sha } } }; },
      getTree: async ({ tree_sha }) => ({ data: { tree: [...st.commits.get(tree_sha).tree.keys()].map((p) => ({ path: p, type: 'blob', sha: `${tree_sha}:${p}` })) } }),
      getBlob: async ({ file_sha }) => { const [c, ...p] = file_sha.split(':'); return { data: { content: b64(st.commits.get(c).tree.get(p.join(':'))) } }; },
      createBlob: async ({ content }) => { const id = sha('b'); st.blobs.set(id, unb64(content)); return { data: { sha: id } }; },
      createTree: async ({ base_tree, tree }) => {
        const next = new Map(base_tree ? st.commits.get(base_tree).tree : []);
        for (const e of tree) next.set(e.path, e.content !== undefined ? e.content : st.blobs.get(e.sha));
        const id = sha('t'); st.commits.set(id, { tree: next, parents: [] }); return { data: { sha: id } };
      },
      createCommit: async ({ tree, parents }) => ({ data: { sha: mkCommit(st.commits.get(tree).tree, parents) } }),
      createRef: async ({ ref, sha: id }) => { st.refs.set(ref.replace(/^refs\/heads\//, ''), id); log('createRef'); return {}; },
      updateRef: async ({ ref, sha: id }) => { st.refs.set(ref.replace(/^heads\//, ''), id); log('updateRef'); return {}; },
    },
    pulls: {
      list: async ({ owner: o, repo: r, state = 'open', head, page = 1 }) => {
        const name = `${o}/${r}`;
        let list = name === full ? st.pulls : prsByRepo[name] || [];
        if (state !== 'all') list = list.filter((p) => p.state === state);
        if (head) list = list.filter((p) => `${owner}:${p.head.ref}` === head);
        return { data: page > 1 ? [] : list };
      },
      create: async ({ title, body, head, base }) => {
        const p = { number: 100 + st.pulls.length, title, body, state: 'open', head: { ref: head }, base, html_url: `https://github.com/${full}/pull/${100 + st.pulls.length}`, merged_at: null, closed_at: null };
        st.pulls.push(p); log('pulls.create'); return { data: p };
      },
      update: async ({ pull_number, ...rest2 }) => {
        const p = st.pulls.find((x) => x.number === pull_number);
        Object.assign(p, rest2); if (rest2.state === 'closed') p.closed_at = '2026-12-10T12:00:00Z'; log('pulls.update'); return { data: p };
      },
      listReviews: async ({ pull_number }) => ({ data: reviews[pull_number] || [] }),
      listReviewComments: async ({ pull_number }) => ({ data: comments[pull_number] || [] }),
    },
    issues: { createComment: async ({ issue_number, body }) => { st.comments.push({ issue_number, body }); return {}; } },
  };
  return { rest, st, full, files: (ref) => Object.fromEntries(treeAt(ref) || []) };
}

module.exports = { fakeGithub };
