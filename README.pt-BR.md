<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="104" />

# OpenVulcan for DeepSeek Harness

**Alterne entre modelos e contas e escolha as ferramentas para cada tarefa no DeepSeek Harness**

Várias contas · Ferramentas multimodais · Compactação de contexto · Variáveis de ambiente · Temas Vulcan

[![npm](https://img.shields.io/npm/v/%40openvulcan%2Fdsh-openvulcan)](https://www.npmjs.com/package/@openvulcan/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | **Português**

</div>

---

## Sobre o projeto

O OpenVulcan é um plugin de código aberto para as versões desktop e web do DeepSeek Harness (DSH). No mesmo espaço de trabalho, você pode usar uma conta para programar e outra para transcrever reuniões. Entre com a conta do provedor ou informe uma chave de API. Você não precisa de uma conta do OpenVulcan. O provedor define os modelos disponíveis, as cotas e os preços.

## Instalação e atualização

Requer **DSH 0.4.0-rc.1 ou posterior**.

Na lista de plugins do DSH, clique em **Adicionar plug-in** e cole o nome do pacote abaixo. Confira o editor e a versão antes de confirmar a instalação.

~~~text
@openvulcan/dsh-openvulcan
~~~

### Linha de comando

As versões desktop e web usam perfis de plugins separados. Escolha o comando para o seu cliente e repita-o para atualizar.

#### Desktop

Feche o aplicativo, execute o comando com a CLI do DSH que acompanha a versão desktop e abra o aplicativo novamente.

~~~sh
dsh plugin --profile desktop add "@openvulcan/dsh-openvulcan@latest"
~~~

#### Web

Pare o servidor web do DSH, instale o plugin e reinicie o servidor.

~~~sh
dsh plugin --profile web add "@openvulcan/dsh-openvulcan@latest"
dsh web
~~~

## Conecte seu primeiro modelo

1. Nas configurações, abra **Biblioteca de modelos → Adicionar provedor**. Se o provedor já estiver cadastrado, escolha **Adicionar acesso** para outro serviço ou **Adicionar conta** para outra conta do mesmo serviço.
2. Entre na conta ou informe uma chave de API. Ative um modelo e selecione o modelo e a conta no menu da caixa de mensagem do chat.
3. Na lista de plugins, abra os componentes do OpenVulcan. Mantenha o componente principal ativo. Você pode ativar separadamente o gerenciamento de modelos, as variáveis de ambiente e o tema Vulcan.

## Destaques

### ⚙️ Provedores e contas

Gerencie separadamente os planos do ChatGPT, o acesso à API da OpenAI e as assinaturas do Codex. Troque de conta no chat e consulte a cota restante quando o provedor disponibilizar os dados. Ocultar um serviço preserva a seleção de modelos de cada conta.

### 🎙️ Ferramentas multimodais e pesquisa

Consulte **Modelos multimodais → Compatíveis**. Para transcrever áudio, permita o modelo no acesso ao serviço e ative a transcrição na lista de modelos configurados. Você pode escolher o Tavily nas configurações nativas de pesquisa e extração de páginas da web do DSH.

### 🧠 Compactação de contexto

Defina um limite de compactação por modelo ou clique no anel de uso para ajustá-lo em uma conversa. Em uma instalação nova, aparecem apenas as opções de 200K, 256K, 272K, 373K, 500K e 1M que cabem na janela do modelo. Ao atingir o valor escolhido, o histórico é compactado em um momento seguro, sem alterar o tamanho da janela.

### 🔑 Escopo das variáveis de ambiente

Os valores da sessão têm prioridade sobre os do espaço de trabalho, que têm prioridade sobre os globais. Insira os segredos na caixa de diálogo dedicada. A injeção com o nome original só afeta os comandos locais e os novos terminais de ferramentas iniciados pelo DSH. O ambiente do sistema e do usuário permanece intacto. Autorize apenas processos confiáveis, pois eles podem ler o valor original.

### 🎨 Espaço de trabalho Vulcan

Escolha um tema nas configurações gerais e ajuste o tamanho da fonte, a largura de leitura e o idioma na barra superior. Também é possível manter a interface nativa do DSH e usar os outros componentes.

## Documentação e contribuições

[Guia de uso (chinês)](docs/guide.zh-CN.md) · [Compactação (chinês)](docs/context-threshold.md) · [Testes de compatibilidade (chinês)](docs/compatibility.md) · [Catálogo de modelos assinado](https://github.com/OpenVulcan/openvulcan-models)

Contribuições de código e traduções são bem-vindas. Ao relatar um problema em [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), inclua as versões do DSH e do plugin, o cliente e as etapas para reproduzi-lo. Remova credenciais e dados pessoais antes de enviar.

## Licença

[MIT](LICENSE) · [Avisos de terceiros](THIRD_PARTY_NOTICES.md)
