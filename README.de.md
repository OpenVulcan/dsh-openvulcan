<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**Modelle und Konten wechseln und für jede Aufgabe die passenden Werkzeuge in DeepSeek Harness wählen**

Mehrere Konten · Multimodale Werkzeuge · Kontextkomprimierung · Umgebungsvariablen · Vulcan-Designs

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | **Deutsch** | [Русский](README.ru.md) | [Português](README.pt-BR.md)

</div>

---

## Über das Projekt

OpenVulcan ist ein quelloffenes Plugin für die Desktop- und Webversion von DeepSeek Harness (DSH). Im selben Arbeitsbereich kannst du über ein Konto programmieren und über ein anderes Besprechungen transkribieren. Melde dich beim Anbieter an oder gib einen API-Schlüssel ein. Ein OpenVulcan-Konto ist nicht erforderlich. Der Anbieter legt Modellzugriff, Kontingente und Preise fest.

## Installation und Updates

Benötigt wird **DSH 0.4.0-rc.1 oder neuer**.

Wähle in der Plugin-Liste von DSH **Plugin hinzufügen** und füge den Paketnamen ein. Prüfe vor der Installation Herausgeber und Version.

~~~text
@openvulcan/dsh-openvulcan
~~~

### Kommandozeile

Desktop und Web verwenden getrennte Plugin-Profile. Wähle den Befehl für deinen Client und führe ihn für Updates erneut aus.

#### Desktop

Beende die App, führe den Befehl mit der mitgelieferten DSH-CLI aus und öffne die App wieder.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

Beende den laufenden DSH-Webserver, installiere das Plugin und starte den Server neu.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## Das erste Modell einrichten

1. Öffne in den Einstellungen **Modellbibliothek → Anbieter hinzufügen**. Bei einem vorhandenen Anbieter wählst du **Zugang hinzufügen** für einen weiteren Dienst oder **Konto hinzufügen** für ein weiteres Konto beim selben Dienst.
2. Melde dich an oder gib einen API-Schlüssel ein. Aktiviere ein Modell und wähle anschließend Modell und Konto im Modellmenü des Chat-Eingabefelds aus.
3. Öffne in der Plugin-Liste die Komponenten von OpenVulcan. Lass die Hauptkomponente aktiviert. Modellverwaltung, Umgebungsvariablen und Vulcan-Design lassen sich einzeln ein- und ausschalten.

## Funktionen

### ⚙️ Anbieter und Konten

Verwalte ChatGPT-Tarife, OpenAI-API-Zugänge und Codex-Abos getrennt. Wechsle im Chat zwischen kompatiblen Konten und prüfe das Restkontingent, sofern der Anbieter es meldet. Beim Ausblenden eines Dienstes bleibt die Modellauswahl der einzelnen Konten erhalten.

### 🎙️ Multimodale Werkzeuge und Suche

Unter **Multimodale Modelle → Unterstützte Modelle** findest du die verfügbaren Optionen. Gib für die Transkription ein Modell beim jeweiligen Zugang frei und aktiviere die Transkription anschließend in der Liste der konfigurierten Modelle. In den DSH-Einstellungen für Websuche und Seitenabruf kannst du Tavily auswählen.

### 🧠 Kontextkomprimierung

Lege einen Schwellenwert pro Modell fest oder klicke auf die ringförmige Auslastungsanzeige, um ihn für einen Chat zu ändern. Von den Vorgaben 200K, 256K, 272K, 373K, 500K und 1M erscheinen nur Werte, die in das Kontextfenster passen. Sobald der Wert erreicht ist, wird der Verlauf zum nächsten sicheren Zeitpunkt komprimiert. Das Kontextlimit bleibt gleich.

### 🔑 Geltungsbereich von Umgebungsvariablen

Sitzungswerte haben Vorrang vor Arbeitsbereichswerten und diese vor globalen Werten. Gib Geheimnisse im dafür vorgesehenen Dialog ein. Nur lokale Befehle und neu geöffnete Werkzeugterminals von DSH erhalten freigegebene Variablen unter ihrem Originalnamen. System- und Benutzerumgebung bleiben unverändert. Gib nur vertrauenswürdigen Prozessen Zugriff, da sie den Originalwert lesen können.

### 🎨 Vulcan-Arbeitsbereich

Wähle in den allgemeinen Einstellungen ein Design aus. Über die obere Leiste änderst du Schriftgröße, Lesebreite und Sprache. Die anderen Komponenten funktionieren auch mit der ursprünglichen DSH-Oberfläche.

## Dokumentation und Mitarbeit

[Anleitung (Chinesisch)](docs/guide.zh-CN.md) · [Komprimierung (Chinesisch)](docs/context-threshold.md) · [Kompatibilitätstests (Chinesisch)](docs/compatibility.md) · [Signierter Modellkatalog](https://github.com/OpenVulcan/openvulcan-models)

Beiträge zu Code und Übersetzungen sind willkommen. Gib bei Meldungen auf [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues) die DSH- und Plugin-Version, den Client und die Schritte zum Nachstellen an. Entferne vorher Zugangsdaten und persönliche Angaben.

## Lizenz

[MIT](LICENSE) · [Hinweise zu Drittanbietern](THIRD_PARTY_NOTICES.md)
