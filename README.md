# 舞台摘录核验台

供音控、节目编辑和档案员在本地核对舞台录音。它能确认某段麦克风和伴奏是否完整、是否适合播放、是否获准用于指定渠道。通过的摘录交付为单声道 WAV 和一份带出处的凭证。所有演示只用合成样本。

## 运行

需要 Node.js 22 和锁文件中的开发依赖。准备好依赖后，可以离线运行：

```sh
npm test
npm run acceptance
npm run stage -- --help
```

`inventory` 枚举节目单和录音。 `review` 对一份摘录申请出具结论，`slate` 核对一组申请。 `transition` 对一次跨节目的串场申请逐段出具判定，并可带摘录库目录回读各段交付进度；`transition-deliver` 先把已获准且可独立播放的段落写入摘录库，全部段落就绪且边界逐帧相接时再封存整段串场包。 `compare` 对照同一申请在两份材料中的结果。 `deliver` 将通过的申请写入摘录库（收到串场文档时等价于 `transition-deliver`）。 `verify` 核对一个摘录目录，提供原始案件资料时还可复算其来源；遇到串场包目录会自动按串场凭证核验，也可用 `verify-transition`。 `audit` 扫描库里的正式摘录和未办结的临时目录，`audit-transitions` 扫描 `transitions/` 下的整段串场包。 `bridge`、`handoff` 是 `transition` 的命令别名。

正常结果写入标准输出。输入、格式或读写异常退出码为 2，审查无通过资格或盘点发现坏件为 3（串场存在被挡段落或时间轴不连续时同样为 3，但已获准的段落仍会在 `transition-deliver` 中先行落库）。业务原因和覆盖缺口仍从标准输出读取。

## 输入

案件 JSON 包含 `program`、`rights` 和 `captures`。后者是最多 24 个录音文件的路径列表，相对路径以案件文件所在目录为准。节目单有 `id`、`edition`、`title` 与 `cues`。节目有明确的录音设备、音轨批次和修订号，也可要求同时检查伴奏；节目相邻边界可以相接。授权文档的 `show`、`edition` 要和节目单对应，其 `rulings` 声明节目、音轨修订、用途、要交付的音轨及准许或暂停的半开区间。范围单位均为 8 kHz 的样本帧，末端不包含。申请的 `sound` 支持 `mic`、`bed` 和 `mix`，`outlet` 支持 `stage`、`radio`、`archive`。

申请只引用一个节目，最多 45 秒。录音中的完全相同块只纳入一次。缺口、互相覆盖的不同块和找不到节目单指定修订都要写入陈述。通过的申请须同时满足节目电平范围和授权。多个相邻的准许可合并覆盖，一份有效暂停即能挡住它覆盖的范围。节目信号按确切片段测量，现有混音把两路等幅相加并限制在 PCM-16 的范围，保留削波数。节目和请求示例可参阅 `examples/sample.ts`。

## 串场申请

要保留“上一首唱完、主持人串场、下一首开始”的连贯声音时，用一份串场文档把三个（或更多）属于不同 cue 的段落作为同一次申请：

```json
{
  "id": "morning-handoff-011",
  "sound": "mix",
  "outlet": "radio",
  "segments": [
    {"id": "out-tail", "cue": "song-out", "start": 1600, "end": 2400},
    {"id": "host-talk", "cue": "host-bridge", "start": 2400, "end": 4000},
    {"id": "in-head", "cue": "song-in", "start": 4000, "end": 4800}
  ]
}
```

段落按播放顺序声明，窗口使用与 cue、录音相同的 8 kHz 绝对帧坐标，半开区间。每段复用单段申请的全部校验（每段不超过 45 秒），也可在段内用 `sound`、`outlet` 覆盖申请级取值。所有段落长度合计不超过 180 秒，段 id 不得重复。

`transition <case> <transition> [store]` 的报告包含：

- `segments`（与 `items` 同一数组）：每段的完整 `decision`、摘要 `verdict`、`accepted`、`reasons`、`coverage`、`use`、设备/批次/修订和输出测量，即该段的判定；
- `continuity`：相邻段落是否逐帧相接（`joins` 给出接合帧、是否命中 cue 边界、`gaps`/`overlaps`），以及各段音轨覆盖是否完整；`ready` 仅在全部段落获准且时间轴连续时为真；
- `faults`：把缺口、重叠、缺录音、权限未齐、暂停和电平问题 flatten 成 `{reason, cue, segment, track, start, end}`，精确到受影响的帧区间和节目条目。故障严格按段归属：换场一侧伴奏损坏只记在该侧 cue 上，相邻合格段的有效范围不会被并入坏件；
- 给出 `store` 目录时附加 `progress`：按“段 id + 节目指纹 + 判定摘要”把库中凭证归位为 `delivered`、`changed`、`superseded` 或 `pending`。

`transition-deliver <case> <transition> <store>` 对每个已获准段落调用既有签发与留存流程，落为普通的 `excerpt.wav` + `receipt.json` 凭证（幂等），因此合格段落可以先领、先播。只有 `ready` 时才把各段已交付波形按顺序逐帧拼接成整段时间轴，写入 `<store>/transitions/<uid>/transition.wav` 与 `transition.json`。串场凭证的 `timeline` 逐段记录节目归属（cue、标题、take、设备、修订、绝对起止帧）、在合并轴上的 `offset`/`frames`、该段判定摘要与段落凭证 uid、用途许可 id；凭证 uid 覆盖全部内容并绑定案件的节目指纹与授权指纹。`verify-transition <folder> [case]`（或对该目录使用 `verify`）会重算各段、重拼波形并比对凭证，原始案件必须就是签发时的那一版节目单。

节目单在播出前移动下一个节目起点时，节目指纹随之改变：旧的段落凭证和旧串场包仍可用当时的案件文件经 `verify`/`verify-transition` 按原边界复算；用新版案件核验旧凭证会得到 `source documents do not match`。对新版串场申请做进度回读时，同 id 的旧凭证标记为 `superseded` 并保留旧区间，新版领取产生新的段落凭证与新串场包；整段凭证只引用同一节目指纹下重新判定的段落，两版归属不会混在一条时间轴里。

## 录音与交付

PUL1 录音使用小端整数。开头是标识和采样率，接着是带一字节长度的 UTF-8 标识、修订号和块数。块头分别声明音轨、编码、起始帧、帧数和载荷长度。PCM 用有符号 16 位样本。差分块以一个 PCM 样本开始，后续用最多三字节的无符号码表示有符号差值。每块后保存覆盖块头与载荷的 SHA-256，最后的 32 字节覆盖包内其余内容。单包最大 4 MiB。 `examples/sample.ts` 提供可生成的普通录音。

正式摘录目录名为凭证标识，内容为 `excerpt.wav` 和 `receipt.json`。多次交付完全相同的凭证只留一份。独立核对可发现凭证、声音和块覆盖相互失配。带原始资料的核对还会重新计算权限、取样和电平，以验证凭证所指的是那一笔交付。摘要用于核对内容一致性，签发人身份由交接流程另行确认。整段串场包放在摘录库的 `transitions/<串场凭证标识>/` 下，内容为 `transition.wav` 和 `transition.json`；其每一段仍是上述正式摘录目录中的独立凭证，`audit-transitions` 单独扫描该子目录，不影响 `audit` 对正式摘录的既有结果。
