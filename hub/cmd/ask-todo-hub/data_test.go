package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func sess(now time.Time, id string, age time.Duration, v int, items string) string {
	return `{"version":` + itoa(v) + `,"sessionId":"` + id + `","label":"` + id + `","updatedAt":` +
		itoa64(now.Add(-age).UnixMilli()) + `,"items":` + items + `}`
}
func itoa(i int) string     { return itoa64(int64(i)) }
func itoa64(i int64) string { b, _ := json.Marshal(i); return string(b) }

func TestParseAndStale(t *testing.T) {
	now := time.Now()
	if _, ok := parseSession([]byte(sess(now, "a", time.Second, 1, `[]`)), now); !ok {
		t.Fatal("fresh should parse")
	}
	if _, ok := parseSession([]byte(sess(now, "a", 121*time.Second, 1, `[]`)), now); ok {
		t.Fatal("stale should be skipped")
	}
	if _, ok := parseSession([]byte(sess(now, "a", time.Second, 2, `[]`)), now); ok {
		t.Fatal("unknown version should be skipped")
	}
	if _, ok := parseSession([]byte(`{bad`), now); ok {
		t.Fatal("garbage should be skipped")
	}
}

func TestOpenQuestionsOrder(t *testing.T) {
	now := time.Now()
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "sessions"), 0o755)
	w := func(n, body string) { os.WriteFile(filepath.Join(dir, "sessions", n+".json"), []byte(body), 0o644) }
	w("a", sess(now, "a", 0, 1, `[{"id":"q1","kind":"question","text":"新","createdAt":2000},{"id":"t1","kind":"todo","text":"x"},{"id":"q0","kind":"question","text":"done","isDone":true}]`))
	w("b", sess(now, "b", 0, 1, `[{"id":"q9","kind":"question","text":"古","createdAt":1000}]`))
	qs := openQuestions(loadSessions(dir, now))
	if len(qs) != 2 || qs[0].Item.ID != "q9" || qs[1].Item.ID != "q1" {
		t.Fatalf("order: %+v", qs)
	}
}

func TestWriteInbox(t *testing.T) {
	dir := t.TempDir()
	p, err := writeInbox(dir, "sid", Request{Action: "answer", ItemID: "q2", Value: "今日流す"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(p, ".json") || filepath.Base(filepath.Dir(p)) != "sid" {
		t.Fatal(p)
	}
	ents, _ := os.ReadDir(filepath.Dir(p))
	if len(ents) != 1 {
		t.Fatalf("tmp left behind: %v", ents)
	}
	b, _ := os.ReadFile(p)
	var m map[string]any
	json.Unmarshal(b, &m)
	if m["version"] != float64(1) || m["action"] != "answer" || m["itemId"] != "q2" || m["value"] != "今日流す" || m["from"] != "hub" || m["at"] == nil {
		t.Fatalf("shape: %s", b)
	}
	p2, _ := writeInbox(dir, "sid", Request{Action: "done", ItemID: "t1"})
	b2, _ := os.ReadFile(p2)
	if strings.Contains(string(b2), `"value"`) {
		t.Fatalf("done must not carry value: %s", b2)
	}
}
