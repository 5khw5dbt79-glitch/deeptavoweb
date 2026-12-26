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

export const writingTones = [
  { id: 'auto', label: '跟随语境', prompt: '沿用玩家原有的语气和称呼。' },
  { id: 'warm', label: '温柔', prompt: '语气温柔，回应对方的具体感受，避免空泛安慰。' },
  { id: 'playful', label: '俏皮', prompt: '语气俏皮，从对方话里挑一个细节轻轻打趣。' },
  { id: 'quiet', label: '克制', prompt: '语气克制，用停顿或小动作表达没说出口的话。' },
  { id: 'direct', label: '直率', prompt: '语气直率，明确表达自己的意图，不绕弯子。' },
];

export const writingLengths = [
  { id: 'auto', label: '自动' },
  { id: 'short', label: '简短', prompt: '每条约 10–30 字，抓住一个重点。' },
  { id: 'regular', label: '适中', prompt: '每条约 40–80 字。' },
  { id: 'long', label: '细致', prompt: '每条约 90–150 字，用具体细节丰富表达，避免重复。' },
];

export const writingModes = [
  { id: 'ideas', label: '找灵感', hint: '从三个不同角度接话', task: '分别从顺势回应、试探追问、主动行动三个角度写，三条要有不同的意图。' },
  { id: 'voice', label: '帮我写', hint: '按主角设定和你的说话习惯起草', task: '模仿玩家最近的用词、句长与称呼，结合主角性格和双方关系，写出三种可以直接发送的第一人称回应。若有草稿，沿着它的意思写完整。' },
  { id: 'polish', label: '润色', needsDraft: true, hint: '保留原意，让表达更自然', task: '保留草稿的事实和意图，分别写出精炼、口语、含蓄三个版本，不推进额外剧情。' },
  { id: 'expand', label: '扩写', needsDraft: true, hint: '为草稿补充动作、感受或场景细节', task: '保留草稿原意与事实，分别通过玩家的动作、感受、眼前环境丰富表达，不虚构过往经历。' },
];

export function parseSuggestions(raw) {
  const lines = String(raw || '').split(/\r?\n/)
    .map(line => line.replace(/^\s*(?:[（(]?[1-3一二三][、.．)）\]](?!\d)|[-*•]\s+)\s*/, '').trim())
    .filter(line => line && !line.startsWith('```'));
  return [...new Set(lines)].slice(0, 3);
}
