/** #549: only the allowlisted fields of already authorized target read DTOs.
 * IDs are used solely for deduplication / joining and never serialized. */
import type {MyPlanDayTask} from "./target-my-plan-day-task-read-model";
import type {AttentionCandidate} from "./target-attention-read-model";
import type {TargetGlobalProject} from "./target-global-project-read-model";

type Bucket = "today" | "tomorrow" | "upcoming" | "attention" | "undated";
type Task = Pick<MyPlanDayTask,"taskId"|"title"|"projectId"|"areaKind"|"whenOn"|"dueOn">;
type ContextInput = {
  today: readonly Task[]; tomorrow: readonly Task[]; upcoming: readonly Task[];
  attention: readonly AttentionCandidate[]; undated: readonly Task[];
  projects: readonly TargetGlobalProject[];
  truncated: boolean;
};

export function buildTargetAssistantContext(input: ContextInput): string {
  const projects = input.projects.slice(0,30);
  const names = new Map(projects.map(p=>[p.id,p.title]));
  const tasks = new Map<string,{title:string;when:string|null;due:string|null;
    status:"open";area:"private"|"shared";project:string|null;buckets:Bucket[]}>();
  let truncated = input.truncated || input.projects.length>30 || input.undated.length>10;
  const buckets: [Bucket,readonly Task[]][] = [
    ["today",input.today],["tomorrow",input.tomorrow],["attention",input.attention],
    ["upcoming",input.upcoming],["undated",input.undated.slice(0,10)],
  ];
  for (const [bucket,rows] of buckets) for (const task of rows) {
    const existing = tasks.get(task.taskId);
    if (existing) { if (!existing.buckets.includes(bucket)) existing.buckets.push(bucket); continue; }
    if (tasks.size>=60) {truncated=true;continue;}
    tasks.set(task.taskId,{title:task.title,when:task.whenOn,due:task.dueOn,status:"open",
      area:task.areaKind,project:task.projectId===null?null:names.get(task.projectId)??null,
      buckets:[bucket]});
  }
  const dto={truncated,tasks:[...tasks.values()],projects:projects.map(p=>({title:p.title,area:p.areaKind,status:p.status}))};
  // Keep the JSON structurally valid, not a cut-off string; prioritize tasks.
  let serialized=JSON.stringify(dto);
  while (Buffer.byteLength(serialized,"utf8")>12*1024) {
    dto.truncated=true;
    if (dto.projects.length) dto.projects.pop();
    else if (dto.tasks.length) dto.tasks.pop();
    else break;
    serialized=JSON.stringify(dto);
  }
  return serialized;
}
