# フォローアップ要望: カード一覧APIの絞り込み強化と一括更新

発行: 2026-12-14（`REQUEST_REALTIME_SYNC.md` の実装後に、利用側エージェントが実運用で感じた残り要望）

## 前提（実装済み・動作確認済み）

- 双方向同期APIは要望どおり動作した: `GET /api/cards?project=&label=`、`PATCH /api/cards/by-label/<label>?project=`（楽観ロック409、曖昧一致409、不存在404）、`GET /api/events/stream?project=`（SSE）。
- 進捗表HTMLは役目を終えた: 判定の正式な置き場所はkanbanのReview Boardタブとカードそのものになった。旧HTML生成器はAPI読みに切り替え済みで、スナップショット的なフォールバックとして残す。
- 実例の規模: comfyuiボードのレビュー対象45件（`review:sz3` ラベル、うちpass 6件・retake 34件）。

## 実測した現行挙動（2026-12-14、comfyuiプロジェクト）

| リクエスト | 結果 |
|---|---|
| `GET /api/cards?project=comfyui&label=sz3prog` | 200、49件 |
| `GET ...&label=sz3prog,pass` | 200、**0件**（カンマ区切りはリテラルなラベル名として扱われる） |
| `GET ...&label=sz3prog&label=pass` | 200、49件（繰り返しパラメータは交差にならない） |
| `GET ...&label=sz3prog&column=done` / `columnId=done` | 200、49件（列フィルタは効いていない。done列の4件だけになるはず） |
| `GET ...&label=sz3prog&updatedSince=2026-12-14T00:00:00Z` | 200、49件（無視される） |
| `PATCH /api/cards/by-label/pass?project=comfyui`（複数一致） | 409 CONFLICT、`details.ids` 付きで「idで指定せよ」と返る。**これは要望どおりで満足** |
| `PATCH /api/cards/by-label/run:nope?project=comfyui` | 404 NOT_FOUND。満足 |

## 要望1: 複数ラベルのAND絞り込み

エージェントの日常クエリは「ある集合 × 判定状態」の交差。クライアント側で絞り直しても動くが、一覧取得のたびに全件引くことになる。

```http
GET /api/cards?project=comfyui&label=review:sz3&label=retake
→ 200、34件（review:sz3 かつ retake のみ）

GET /api/cards?project=comfyui&label=review:sz3&label=pass
→ 200、6件（#11,#21,#49,#56,#57,#58）
```

カンマ区切り `?labels=review:sz3,retake` の形でもよいが、繰り返しパラメータ方式が素直。意味はANDで固定したい。

## 要望2: 列（column）フィルタ

```http
GET /api/cards?project=comfyui&label=review:sz3&column=todo
→ 200、todo列のレビュー対象だけ（判定待ちキュー）
```

実例: 承認済み・続き生成待ちのpassカードと、未判定のカードを列で分けられると、エージェントの自走チェックが「todoに滞留しているpassだけ拾う」みたいな素直なクエリになる。`column` と `columnId` のどちらでもよい（両対応が望ましい）。

## 要望3: 更新カーソル（updatedSince）

SSEは接続し続ける常駐プロセス向け。ターン駆動のエージェント（数十分おきに起きる自走チェック）は接続を維持できないため、差分ポーリング用のカーソルが欲しい。

```http
GET /api/cards?project=comfyui&label=review:sz3&updatedSince=2026-12-14T20:00:00Z
→ 200、その時刻以降に更新されたカードだけ（versionとupdated_at付き）
```

現行の代替は全件取得（49件）で、規模が小さい間は問題ない。ただしレビュー対象が数百件規模になると無駄が効いてくる。

## 要望4: ラベル一括PATCH（bulk by-label）

実例: レビュー対象45件への `review:sz3` ラベル付けとプレビュー用ref設定を、APIに一括口が無くてDBを直接スクリプトで更新した。イベントも飛ばず、API経由の監査も残らない。

```http
PATCH /api/cards/by-label/review:sz3?project=comfyui
Body: { "labels_add": ["review:sz3"], "apply_all": true }
→ 200 { "updated": [ { "id": 11, "version": 5 }, ... ] }
```

- `apply_all` 明示時のみ複数一致を許可する（既存の曖昧一致409は、単体更新のまま維持）。
- 各カードversion+1、カードごとの `card_changed` イベント発行。
- 途中のversion競合は全体を落とさず、結果にスキップしたidを列挙する（部分成功レポート）。

## 要望5: `ref` をPATCHで書けるようにする

エージェントが生成完了後に成果物動画のパスをカードへ登録すると、Review Boardタブのプレビューが自動で灯る。現在はDB直書きで入れた。

```http
PATCH /api/cards/by-label/run:sz3_cow_maid_v2?project=comfyui
Body: { "ref": "D:/Application/ComfyUI/output/h3_chains/sz3_cow_maid_v2/final/sz3_cow_maid_v2_av.mp4", "version": 5 }
→ 200、更新後のカード（ref入り）
```

## 受入条件（具体例チェック）

1. `label=review:sz3&label=pass` の交差が6件（#11,#21,#49,#56,#57,#58）で返る。
2. `label=sz3prog&column=done` が4件（superseded）だけを返し、`label=sz3prog` 単体は49件のまま。
3. `updatedSince` に未来の時刻を渡すと0件、過去を渡すと全件相当が返る（パラメータが無視されない）。
4. 一括PATCHで45件にテスト用ラベルを付け→外し、全件のversionが+kされ、イベントがカードごとに流れる。
5. `ref` 付きPATCH後にGETしたカードにrefが入り、Review Boardタブでプレビューが出る。

## 非目標

- OR検索や全文検索。ANDの組み合わせで業務クエリは足りる。
- 一括PATCHのトランザクション性（全件成功か全件失敗か）。部分成功＋レポートで十分。
