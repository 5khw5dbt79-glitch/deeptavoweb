// 角色回复与玩家帮写使用不同的视角，角色风格不改变玩家的说话方式。
export const replyStyles = [
  { id: 'preset', label: '跟随预设' },
  { id: 'chat', label: '自然短聊', prompt: '用一到三句口语直接接话，保留角色独有的用词和停顿。忽略长篇字数下限、固定开场动作及景物描写比例，允许只说台词。' },
  { id: 'scene', label: '沉浸叙事', prompt: '用两到四个短段落描写角色当下的所见所感。选一个与情节相关的细节，让动作和对白相互补充，少用抽象形容。' },
  { id: 'plot', label: '推进剧情', prompt: '从已有线索引出一个具体变化，让角色采取有动机的行动。写到玩家可以介入的节点就停，别列出选项或突然跳转场景。' },
];

export function replyStyleInstruction(id) {
  const style = replyStyles.find(item => item.id === id);
  if (!style?.prompt) return '';
  return [
    '【本轮回复风格 · ' + style.label + '】若与既有篇幅或节奏要求冲突，以本条为准。',
    style.prompt,
    '接住玩家刚才的具体话语或动作，延续已发生的事实。避免复述上一句、套用相同开头或每次都以提问收尾。',
    '只写角色能感知的事，不替玩家说话、行动或做决定。台词用「」，内心独白用（），叙述自然分段。',
  ].join('\n');
}

export const writingModes = [
  { id: 'ideas', label: '找灵感', hint: '从三个不同角度接话', task: '分别从顺势回应、试探追问、主动行动三个角度写，三条要有不同的意图。' },
  { id: 'voice', label: '帮我写', hint: '按主角设定和你的说话习惯起草', task: '模仿玩家最近的用词、句长与称呼，结合主角性格和双方关系，写出三种可以直接发送的第一人称回应。若有草稿，沿着它的意思写完整。' },
  { id: 'polish', label: '润色', needsDraft: true, hint: '保留原意，让表达更自然', task: '保留草稿的事实、意图和语气，分别写出精炼、口语、含蓄三个版本，不推进额外剧情。' },
  { id: 'expand', label: '扩写', needsDraft: true, hint: '为草稿补充动作、感受或场景细节', task: '保留草稿原意与事实，分别通过玩家的动作、感受、眼前环境丰富表达，不虚构过往经历。' },
];

export function parseSuggestions(raw) {
  const lines = String(raw || '').split(/\r?\n/)
    .map(line => line.replace(/^\s*(?:[（(]?[1-3一二三][、.．)）\]](?!\d)|[-*•]\s+)\s*/, '').trim())
    .filter(line => line && !line.startsWith('```'));
  return [...new Set(lines)].slice(0, 3);
}
