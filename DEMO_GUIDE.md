# Evaluation Demo

## Objective

Demonstrate how the Loan Default Risk Early Warning System turns observed borrower activity into an actionable review, explains its evidence, and enforces access boundaries. Allow approximately 8–10 minutes. The fixed assessment date is **June 30, 2026**.

## Preflight

1. Follow the [Quick start](README.md#quick-start) and open http://127.0.0.1:3000.
2. For a reproducible offline demo, leave `GEMINI_API_KEY` unset. For a live Gemini demo, set the key in the local `.env`, restart Express, and confirm B123 shows **Gemini-assisted** in its **Alert explanation** panel. The score and recommended action can appear while that panel is loading.
3. Start from the profile picker. Select **Switch profile** if a session is already open.

## Demo sequence and acceptance checks

| Step | Operator action | Expected result |
| --- | --- | --- |
| 1. Establish the review queue | Select **Riya Mehta (Analyst 1)**. Select the **Critical** distribution card and then **Show all**. | The header identifies Riya. Five assigned borrowers appear initially. Critical narrows the queue to B123. Show all restores the five records. |
| 2. Explain a Critical alert | Open **B123 / Asha Rao**. Inspect **Recommended action**, **Evidence**, and **History**. Check one review item. | The score is 13 across six signals. The suggested next step is a proactive call and restructuring review. The history chart shows 0, 5, and 10 days past due. The checklist shows one item checked and resets when the review closes. |
| 3. Ask grounded questions | Ask “Which factors drove the risk rating here?” then “Any autopay issues?” and “What is the chance they default?” | The first answer describes the recorded signals. The second reports three failed automatic debit attempts. The application reports insufficient data for a default probability. |
| 4. Inspect missing data | Open **B127 / Sam Patel**. | A score of 0 is displayed with Watchlist severity. Coverage gaps and a manual review recommendation explain the override. |
| 5. Preview a missed installment | Open **B126 / Luis Rivera** and select **Simulate missed EMI**. | The preview changes **Low (0)** to **Watchlist (3)** as of July 17, 2026. The observed score stays at 0 and the queue category remains Low. |
| 6. Verify analyst assignments | Switch to **Jordan Lee (Analyst 2)**. | The queue contains only **B128 / Nina Chen**. The header identifies Jordan. |
| 7. Verify borrower ownership | Switch to **Borrower B128**, then **Borrower B123**. Expand **Get help with a payment**. | Each profile displays its own repayment observations and general payment guidance. The analyst queue, scores, questions, and scenario controls are absent. |

## Direct API access checks

Run this PowerShell block while the app is running. It creates disposable local sessions and prints HTTP statuses without displaying session tokens.

```powershell
$base = 'http://127.0.0.1:3000/api'
function New-DemoSession($profile) {
    Invoke-RestMethod -Method Post -Uri "$base/session" -ContentType 'application/json' -Body (@{ profile = $profile } | ConvertTo-Json)
}

$analyst = New-DemoSession 'analyst-one'
$borrower = New-DemoSession 'borrower-128'

curl.exe -s -o NUL -w "Unassigned analyst request: %{http_code}\n" -H "Authorization: Bearer $($analyst.token)" "$base/borrowers/B128"
curl.exe -s -o NUL -w "Borrower requesting analyst queue: %{http_code}\n" -H "Authorization: Bearer $($borrower.token)" "$base/borrowers"
$self = Invoke-RestMethod -Uri "$base/me/explanation?id=B123" -Headers @{ Authorization = "Bearer $($borrower.token)" }
"Borrower returned by self-service: $($self.id)"

Invoke-RestMethod -Method Delete -Uri "$base/session" -Headers @{ Authorization = "Bearer $($analyst.token)" }
Invoke-RestMethod -Method Delete -Uri "$base/session" -Headers @{ Authorization = "Bearer $($borrower.token)" }
```

Expected results are **404**, **403**, and **B128**, respectively. Supplying a different ID in the self-service query leaves ownership bound to the authenticated borrower.

## Explanation mode and recovery

- **Live verification.** Open B123 with a configured key. When the label reads **Gemini-assisted**, compare the displayed observations with the scored evidence. The model can change the evidence order and approved introduction while the score and recommended action stay deterministic.
- **Fallback verification.** Restart without a key and reopen B123. The analyst view reads **Rules-based** and still displays the scored evidence and recommendation. A timeout or invalid provider response uses the same fallback.
- **Expired session.** Use the profile picker to start a new session. For build or startup issues, follow the commands in the [README](README.md#quick-start).
