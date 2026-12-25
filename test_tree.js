const allTasks = [
    {id: '6a1b386f9d12a019b5a44683', list_id: '6a19547bb200d195b54df299', parent_id: null, text: 'Portfolio', description: '', completed: true, level: 0, order: 0},
    {id: '6a1b38989d12a019b5a44684', list_id: '6a19547bb200d195b54df299', parent_id: null, text: 'Internova', description: '', completed: false, level: 0, order: 2},
    {id: '6a1b38a69d12a019b5a44685', list_id: '6a19547bb200d195b54df299', parent_id: '6a1b38989d12a019b5a44684', text: 'Add Credit System', description: '', completed: true, level: 1, order: 0}
];

const tree = [];
const lookup = {};
allTasks.forEach(t => { t.children = []; lookup[t.id] = t; });
allTasks.forEach(t => {
    if (t.parent_id && lookup[t.parent_id]) lookup[t.parent_id].children.push(t);
    else tree.push(t);
});

function sortNodes(nodes) {
    nodes.sort((a, b) => {
        const diff = (a.order || 0) - (b.order || 0);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    nodes.forEach(n => sortNodes(n.children));
}
sortNodes(tree);

console.log(JSON.stringify(tree, null, 2));
