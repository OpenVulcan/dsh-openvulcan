<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**Projekte ordnen, Modelle und Konten wechseln und Coding-Tools in DSH auf dem Desktop und im Web ergänzen.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | **Deutsch** | [Русский](README.ru.md) | [Português](README.pt-BR.md)

[Installation und Updates](#installation-und-updates) · [Projektgruppen und Design](#projektgruppen-und-design) · [Anbieter und Konten](#anbieter-und-konten) · [Nutzungsstatistik](#nutzungsstatistik) · [VulcanSkills](#vulcanskills) · [Kommandozeile](#kommandozeile)

</div>

![Dunkles Vulcan-Design mit Projektgruppen und dauerhaft sichtbarer Suche](docs/screenshots/workspace.png)

*Die Screenshots zeigen die Entwicklungsversion von OpenVulcan in DSH mit Beispieldaten. Die auf npm veröffentlichte Version kann davon abweichen.*

## Installation und Updates

Benötigt wird **DSH 0.4.0-rc.1 oder neuer**.

Wir haben die Änderungen in DSH `0.4.0-rc.2` und `0.4.1-alpha.1` geprüft. OpenVulcan 0.1.48 nutzt die neuen Schnittstellen für die Autorisierung weiterer DeepSeek-Konten und das Speichern generierter Medien. Die [Kompatibilitätsübersicht](docs/compatibility.md) (auf Chinesisch) erklärt, wie wir anhand der Änderungen die Tests auswählen.

Wähle in der Plugin-Liste von DSH **Plugin hinzufügen** und füge den Paketnamen ein. Prüfe vor der Installation Herausgeber und Version.

~~~text
dsh-openvulcan
~~~

Installiere nur ein Paket. Wer bereits `@openvulcan/dsh-openvulcan` nutzt, kann es direkt aktualisieren und alle Einstellungen behalten.

OpenVulcan ist ein quelloffenes Plugin. Du kannst deine vorhandenen Anbieterkonten verwenden und brauchst kein OpenVulcan-Konto. Modellzugriff, Kontingente und Preise legt der Anbieter fest.

### Das erste Modell einrichten

1. Öffne in den Einstellungen **Modellbibliothek → Anbieter hinzufügen**. Bei einem vorhandenen Anbieter wählst du **Zugang hinzufügen** für einen weiteren Dienst oder **Konto hinzufügen** für ein weiteres Konto beim selben Dienst.
2. Melde dich an oder gib einen API-Schlüssel ein. Aktiviere ein Modell und wähle anschließend Modell und Konto im Modellmenü des Chat-Eingabefelds aus.

Lass in der Plugin-Liste unter OpenVulcan die Hauptkomponente aktiviert. Modellverwaltung, Projektgruppen, Nutzungsstatistik, Archivverwaltung, Benachrichtigungen, VulcanSkills, Umgebungsvariablen und Vulcan-Design lassen sich einzeln ein- und ausschalten.

Unter **Einstellungen → Benachrichtigungen** kannst du Meldungen für abgeschlossene und fehlgeschlagene Antworten im Hintergrund getrennt aktivieren. Ein Klick öffnet den Chat. Auf jedem Gerät sind Meldungen zunächst ausgeschaltet und Chattitel standardmäßig ausgeblendet.

## Projektgruppen und Design

Wähle in den Einstellungen **Projektgruppen → Gruppiert**. Markiere mehrere Arbeitsbereiche und erstelle eine Gruppe oder ziehe Projekte in der Seitenleiste in eine Gruppe. Projekte und ganze Gruppen kannst du oben anheften. Beim Wechsel zurück zum DSH-Layout bleiben Gruppen und Reihenfolge gespeichert. Die Dateien bleiben an ihrem Ort.

Im Vulcan-Layout ist das Suchfeld für Projekte und Sitzungen unter der Schaltfläche für neue Sitzungen immer sichtbar. Mit den Schaltflächen daneben änderst du die Ansicht und fügst Arbeitsbereiche hinzu. Wähle in den allgemeinen Einstellungen ein Design aus. Über die obere Leiste änderst du Schriftgröße, Lesebreite und Sprache. Die anderen Komponenten funktionieren auch mit der ursprünglichen DSH-Oberfläche.

Das Symbol über den Einstellungen öffnet die Modellverwaltung. Die Fußleiste zeigt Kontonutzung, Gesprächsrunden und Kontextbelegung. Das GitHub-Symbol führt zu diesem Repository. Wenn eine kompatible npm-Version verfügbar ist, öffnet der Update-Hinweis unten rechts die Plugin-Details zum Bestätigen des Updates.

## Anbieter und Konten

Die Modellbibliothek enthält den ganzen Katalog. **DSH und native Plugins, die seine Modellliste abfragen, sehen nur aktivierte Chatmodelle.** Lege die Auswahl für einen Zugang fest und schränke sie dann pro Konto ein.

Verwalte ChatGPT-Tarife, OpenAI-API-Zugänge und Codex-Abos getrennt. Wechsle im Chat zwischen kompatiblen Konten und prüfe das Restkontingent, sofern der Anbieter es meldet. Beim Ausblenden eines Dienstes bleibt die Modellauswahl der einzelnen Konten erhalten.

Mit einem OpenAI-API-Konto kannst du auch Bilder erzeugen und Audio transkribieren. Klappe ein Codex- oder ChatGPT-Modell auf, um je nach Konto Fast oder Ultrafast zu wählen. Voreingestellt ist Standard. Höhere Geschwindigkeiten können mehr Guthaben verbrauchen.

Der Modellkatalog ist schreibgeschützt. Bei von OpenVulcan gepflegten Diensten werden neue kompatible Chatmodelle automatisch aktiviert. In den Einstellungen des Eintrags können Sie Modelle deaktivieren oder per ID hinzufügen. Vorhandene Einstellungen und deaktivierte Modelle bleiben bei Updates erhalten. OpenDesign-Konten erscheinen erst nach erfolgreicher Anmeldung.

![Getrennte Zugänge für OpenAI API und Codex mit Beispielkontingenten](docs/screenshots/accounts.png)

## Nutzungsstatistik

Wähle in den Einstellungen einen Tag in der Jahresansicht aus, um die Anfragen dieses Tages zu prüfen. Gruppiere die Daten nach Modell, Anbieter oder Konto und fasse bei Bedarf Konten desselben Dienstes zusammen. Die Schätzung nutzt täglich aktualisierte Preise und berücksichtigt Kontextlänge, Tageszeit und Cache-Nutzung. Für Modellaliasnamen kannst du ein Referenzmodell oder eigene Preise festlegen. Anfragen ohne Preis bleiben in der Kostensumme unberücksichtigt.

In der Archivverwaltung kannst du nach Projekt filtern, Unterhaltungen wiederherstellen und vor dem endgültigen Löschen prüfen, welche Sitzungen betroffen sind. Die Nutzungsstatistik bleibt separat gespeichert. In der Datenverwaltung kannst du Einträge vor einem bestimmten Datum löschen. Der gewählte Tag bleibt erhalten.

![Token-Verlauf, Jahresansicht und letzte Anfragen](docs/screenshots/usage.png)

## VulcanSkills

Die Skill-Verwaltung ist integriert. Installiere [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) unter **Einstellungen → VulcanSkills → Offizielle Skills**, um lokalen Code zu durchsuchen. Lade die Anleitung mit `/codekit` im Chat und frage nach der Struktur eines Repositorys oder dem Syntaxbaum einer Datei.

Für lokale Dokumente kannst du in DSH Desktop aus derselben Liste [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) installieren. Mit `/vulcan-work` kannst du PDF-Formulare ausfüllen, Excel-Formeln prüfen und Word- oder PowerPoint-Dateien bearbeiten. Work und CodeKit sind optional und lassen sich getrennt aktualisieren.

Klappe den Skill auf, um den Aufruf für jedes Werkzeug einzustellen. Im Beispiel ist `repo_map` direkt verfügbar. Die KI kann `ast_tree` bei Bedarf über `vulcan_skills_call` finden und aufrufen. Lange Ergebnisse erscheinen als Vorschau und lassen sich vollständig seitenweise abrufen.

![CodeKit mit sechs expliziten Werkzeugen und einer impliziten Aktion](docs/screenshots/vulcanskills.png)

Unter **Skill hinzufügen** kannst du ein Verzeichnis auf dem DSH-Host, ein `.tgz`-Archiv oder `npm:paket@version` mit fester Version angeben. Installiere nur Skills aus vertrauenswürdigen Quellen.

## Multimodale Werkzeuge und Suche

Für Bilderzeugung, Transkription und Websuche kannst du jeweils einen eigenen Anbieter wählen und dein Chatmodell beibehalten.

Markieren Sie ein Modell in den multimodalen Einstellungen oder legen Sie es als Standard fest, um es für die KI freizugeben. Neue Modelle sind deaktiviert. Sie können mehrere Modelle pro Aufgabe wählen und das Konto für jedes Modell wechseln. Suche und Seitenabruf verwenden die Diensteinstellungen von DSH. Skills wie `openvulcan-video-gen` laden automatisch die ausgewählten Modelle und das Standardmodell für die jeweilige Aufgabe. Mit `openvulcan-media-list` sehen Sie die gesamte Auswahl.

![Tavily als Suchdienst für DSH](docs/screenshots/multimodal.png)

### Qwen Token Plan

Für Videos stehen HappyWan und Wan 3.0 bereit, für Bilder Qwen Image 3.0 Pro und Wan 2.7. Qwen Audio unterstützt Transkription und Sprachsynthese.

![HappyWan als Standard unter mehreren Videomodellen im Qwen Token Plan](docs/screenshots/token-plan.png)

### Token Rhythm

Mit einem API-Schlüssel für Token Rhythm in der Modellbibliothek kannst du dasselbe Konto für Chat, Bilder und Videos nutzen. Wähle in den multimodalen Einstellungen Qwen Image oder Wan für Bilder und HappyWan oder Wan 3.0 für Videos. Für Modelle mit dem Zusatz Testing kann eine Freischaltung nötig sein.

![Chatmodelle und Werkzeuge für Bilder und Videos bei Token Rhythm](docs/screenshots/tokenrhythm.png)

## Kontextkomprimierung

Bei einem Kontextfenster von **1M** kannst du im Ring der Auslastungsanzeige **500K** für den aktuellen Chat auswählen. Ab 500K komprimiert DSH den Verlauf zum nächsten sicheren Zeitpunkt. Das Fenster bleibt bei 1M. Du kannst pro Modell einen Standard festlegen. Das Menü zeigt nur passende Vorgaben und eigene Werte an.

![Schwellenwert 500K für einen Chat mit Kontextfenster 1M](docs/screenshots/compaction.png)

## Geltungsbereich von Umgebungsvariablen

Sitzungswerte haben Vorrang vor Arbeitsbereichswerten und diese vor globalen Werten. Gib Geheimnisse im dafür vorgesehenen Dialog ein. Nur lokale Befehle und neu geöffnete Werkzeugterminals von DSH erhalten freigegebene Variablen unter ihrem Originalnamen. System- und Benutzerumgebung bleiben unverändert. Gib nur vertrauenswürdigen Prozessen Zugriff, da sie den Originalwert lesen können.

![Geltungsbereiche, verdeckte Werte und MCP-Referenz](docs/screenshots/environment.png)

## Kommandozeile

Desktop und Web verwenden getrennte Plugin-Profile. Wähle den Befehl für deinen Client und führe ihn für Updates erneut aus.

### Desktop

Beende die App, führe den Befehl mit der mitgelieferten DSH-CLI aus und öffne die App wieder.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

Beende den laufenden DSH-Webserver, installiere das Plugin und starte den Server neu.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## Dokumentation und Mitarbeit

[Anleitung (Chinesisch)](docs/guide.zh-CN.md) · [VulcanSkills und CodeKit (Chinesisch)](docs/codekit-and-skills.md) · [Komprimierung (Chinesisch)](docs/context-threshold.md) · [Kompatibilitätstests (Chinesisch)](docs/compatibility.md) · [Signierter Modellkatalog](https://github.com/OpenVulcan/openvulcan-models)

Beiträge zu Code und Übersetzungen sind willkommen. Gib bei Meldungen auf [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) die DSH- und Plugin-Version, den Client und die Schritte zum Nachstellen an. Entferne vorher Zugangsdaten und persönliche Angaben.

## Lizenz

[MIT](LICENSE) · [Hinweise zu Drittanbietern](THIRD_PARTY_NOTICES.md)

Dieses Projekt erlaubt [DSH Plugin](https://dsh-plugin.org/), dieses Repository in das Verzeichnis aufzunehmen und Informationen zum Plugin auf der Website anzuzeigen.
