<div align="center">

<img src="packages/openvulcan/icons/vulcan.png" alt="OpenVulcan" width="84" />

# OpenVulcan for DeepSeek Harness

**Organize projetos, alterne entre modelos e contas e adicione ferramentas de programação ao DSH no desktop e na web.**

[![npm](https://img.shields.io/npm/v/dsh-openvulcan)](https://www.npmjs.com/package/dsh-openvulcan)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Issues](https://img.shields.io/github/issues/OpenVulcan/dsh-openvulcan)](https://github.com/OpenVulcan/dsh-openvulcan/issues)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/OpenVulcan/dsh-openvulcan/pulls)

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Русский](README.ru.md) | **Português**

[Instalação e atualização](#instalação-e-atualização) · [Grupos de projetos e temas](#grupos-de-projetos-e-temas) · [Provedores e contas](#provedores-e-contas) · [Estatísticas de uso](#estatísticas-de-uso) · [VulcanSkills](#vulcanskills) · [Linha de comando](#linha-de-comando)

</div>

![Tema escuro do Vulcan com grupos de projetos e busca sempre visível](docs/screenshots/workspace.png)

*As capturas mostram a versão de desenvolvimento do OpenVulcan no DSH com dados de exemplo. Os recursos podem variar em relação ao pacote publicado no npm.*

## Instalação e atualização

Requer **DSH 0.4.0-rc.1 ou posterior**.

Revisamos as mudanças do DSH `0.4.0-rc.2` e `0.4.1-alpha.1`. OpenVulcan 0.1.48 usa as novas APIs para autorizar contas adicionais do DeepSeek e salvar os arquivos de mídia gerados. O [registro de compatibilidade](docs/compatibility.md) (em chinês) explica como escolhemos os testes com base nas mudanças do DSH.

Na lista de plugins do DSH, clique em **Adicionar plug-in** e cole o nome do pacote abaixo. Confira o editor e a versão antes de confirmar a instalação.

~~~text
dsh-openvulcan
~~~

Instale apenas um pacote. Se já usa `@openvulcan/dsh-openvulcan`, você pode atualizá-lo diretamente e manter suas configurações.

O OpenVulcan é um plugin de código aberto. Use suas contas de provedor sem criar uma conta do OpenVulcan. Cada provedor define o acesso aos modelos, as cotas e os preços.

### Conecte seu primeiro modelo

1. Nas configurações, abra **Biblioteca de modelos → Adicionar provedor**. Se o provedor já estiver cadastrado, escolha **Adicionar acesso** para outro serviço ou **Adicionar conta** para outra conta do mesmo serviço.
2. Entre na conta ou informe uma chave de API. Ative um modelo e selecione o modelo e a conta no menu da caixa de mensagem do chat.

Na lista de plugins, abra as configurações do OpenVulcan e mantenha o componente principal ativo. Você pode ativar separadamente o gerenciamento de modelos, os grupos de projetos, as estatísticas de uso, o gerenciamento de conversas arquivadas, as notificações, o VulcanSkills, as variáveis de ambiente e o tema Vulcan.

Em **Configurações → Notificações**, escolha se deseja receber avisos quando uma resposta em segundo plano terminar ou falhar. Clique no aviso para voltar à conversa. Por padrão, as notificações ficam desativadas em cada dispositivo e os títulos ficam ocultos.

## Grupos de projetos e temas

Nas configurações, escolha **Grupos de projetos → Por grupo**. Selecione vários espaços de trabalho para criar um grupo ou arraste projetos para um grupo na barra lateral. Você pode fixar projetos ou grupos inteiros. Ao voltar ao layout do DSH, os grupos e a ordem são preservados. Os arquivos permanecem no lugar.

No layout Vulcan, o campo de busca de projetos e sessões fica sempre visível abaixo do botão de nova sessão. Os botões ao lado permitem alterar a visualização e adicionar um espaço de trabalho. Escolha um tema nas configurações gerais e ajuste o tamanho da fonte, a largura de leitura e o idioma na barra superior. Também é possível manter a interface nativa do DSH e usar os outros componentes.

O ícone acima de Configurações abre o gerenciador de modelos. A barra inferior mostra o consumo da conta, os turnos da conversa e o uso do contexto. O ícone do GitHub abre este repositório. Quando houver uma versão compatível no npm, clique no aviso no canto inferior direito para conferir a atualização na página do plugin.

## Provedores e contas

A biblioteca mantém o catálogo completo. **Apenas os modelos de chat ativados aparecem no DSH e nos plugins nativos que consultam a lista de modelos do DSH.** Selecione os modelos para o serviço e ajuste a seleção por conta.

Gerencie separadamente os planos do ChatGPT, o acesso à API da OpenAI e as assinaturas do Codex. Troque de conta no chat e consulte a cota restante quando o provedor disponibilizar os dados. Ocultar um serviço preserva a seleção de modelos de cada conta.

A conta da API da OpenAI também serve para gerar imagens e transcrever áudio. Expanda um modelo do Codex ou ChatGPT para escolher Fast ou Ultrafast se sua conta permitir. A velocidade inicial é a padrão. Aumentá-la pode consumir mais créditos.

O catálogo é somente para consulta. Os serviços mantidos pelo OpenVulcan ativam automaticamente novos modelos de conversa compatíveis. Nas configurações da entrada, desative modelos ou adicione outros pelo ID. As atualizações preservam a configuração original e os modelos desativados. As contas do OpenDesign aparecem após o login bem-sucedido.

![Acessos à API da OpenAI e à assinatura do Codex com cotas de exemplo](docs/screenshots/accounts.png)

## Estatísticas de uso

Nas configurações, selecione um dia no mapa de calor anual para ver as solicitações dessa data. Agrupe por modelo, provedor ou conta ou combine contas do mesmo serviço. A estimativa considera os preços atualizados diariamente, o tamanho do contexto, o horário e o uso do cache. Para um modelo com outro nome, escolha um modelo de referência ou defina preços próprios. As solicitações sem preço ficam fora do custo total.

Filtre as conversas arquivadas por projeto, restaure várias de uma vez ou confira as sessões afetadas antes da exclusão permanente. O histórico de uso fica salvo separadamente. Nas estatísticas, você pode excluir registros anteriores a uma data sem apagar os registros daquele dia.

![Uso de tokens, mapa de calor anual e solicitações recentes](docs/screenshots/usage.png)

## VulcanSkills

O gerenciador de habilidades já vem incluído. Para pesquisar código localmente, instale o [CodeKit](https://github.com/OpenVulcan/vulcanskills-codekit) em **Configurações → VulcanSkills → Habilidades oficiais**. Digite `/codekit` no chat para carregar o guia e peça um mapa do repositório ou a árvore sintática de um arquivo.

Para trabalhar com documentos locais, instale o [Vulcan Work](https://github.com/OpenVulcan/vulcanskills-work) pela mesma lista no DSH para desktop. Digite `/vulcan-work` para preencher formulários PDF, conferir fórmulas do Excel ou editar arquivos do Word e do PowerPoint. O Work e o CodeKit são opcionais e podem ser atualizados separadamente.

Expanda a habilidade para configurar a chamada de cada ferramenta. No exemplo, `repo_map` está disponível diretamente. O assistente consulta e chama `ast_tree` sob demanda com `vulcan_skills_call`. Resultados longos têm uma prévia e podem ser lidos na íntegra por páginas.

![CodeKit com seis ferramentas explícitas e uma ação implícita](docs/screenshots/vulcanskills.png)

Em **Adicionar habilidade**, informe um diretório na máquina que executa o DSH, um arquivo `.tgz` ou uma versão fixa com `npm:pacote@versão`. Instale apenas habilidades de fontes confiáveis.

## Ferramentas multimodais e pesquisa

Escolha provedores diferentes para gerar imagens, transcrever áudio e pesquisar na web sem trocar o modelo do chat.

Nas configurações multimodais, marque um modelo ou defina-o como padrão para permitir o uso pela IA. Novos modelos começam desativados. Escolha vários modelos por tarefa e alterne a conta de cada um. A pesquisa e a leitura de páginas usam os serviços escolhidos no DSH. Habilidades como `openvulcan-video-gen` consultam automaticamente os modelos selecionados e o modelo padrão da tarefa. Use `openvulcan-media-list` para ver todas as escolhas.

![Tavily como serviço de pesquisa na web do DSH](docs/screenshots/multimodal.png)

### Qwen Token Plan

Escolha HappyWan ou Wan 3.0 para vídeos, Qwen Image 3.0 Pro ou Wan 2.7 para imagens e Qwen Audio para transcrição e síntese de voz.

![HappyWan como padrão entre vários modelos de vídeo do Qwen Token Plan](docs/screenshots/token-plan.png)

### Token Rhythm

Adicione uma chave de API do Token Rhythm à biblioteca de modelos para usar a mesma conta no chat e na geração de imagens e vídeos. Nas configurações multimodais, escolha Qwen Image ou Wan para imagens e HappyWan ou Wan 3.0 para vídeos. Os modelos com a indicação Testing podem exigir acesso adicional.

![Modelos de chat e ferramentas de imagem e vídeo do Token Rhythm](docs/screenshots/tokenrhythm.png)

## Compactação de contexto

Para um modelo com janela de **1M**, clique no anel de uso e escolha **500K** para a conversa atual. Ao atingir 500K, o DSH compacta o histórico no próximo momento seguro. O limite continua em 1M. Você pode definir um padrão por modelo. O menu exibe apenas os valores predefinidos e personalizados que cabem na janela.

![Compactação em 500K para uma conversa com janela de 1M](docs/screenshots/compaction.png)

## Escopo das variáveis de ambiente

Os valores da sessão têm prioridade sobre os do espaço de trabalho, que têm prioridade sobre os globais. Insira os segredos na caixa de diálogo dedicada. A injeção com o nome original só afeta os comandos locais e os novos terminais de ferramentas iniciados pelo DSH. O ambiente do sistema e do usuário permanece intacto. Autorize apenas processos confiáveis, pois eles podem ler o valor original.

![Escopos das variáveis de ambiente, valores ocultos e referência MCP](docs/screenshots/environment.png)

## Linha de comando

As versões desktop e web usam perfis de plugins separados. Escolha o comando para o seu cliente e repita-o para atualizar.

### Desktop

Feche o aplicativo, execute o comando com a CLI do DSH que acompanha a versão desktop e abra o aplicativo novamente.

~~~sh
dsh plugin --profile desktop add "dsh-openvulcan@latest"
~~~

### Web

Pare o servidor web do DSH, instale o plugin e reinicie o servidor.

~~~sh
dsh plugin --profile web add dsh-openvulcan
dsh web
~~~

## Documentação e contribuições

[Guia de uso (chinês)](docs/guide.zh-CN.md) · [VulcanSkills e CodeKit (chinês)](docs/codekit-and-skills.md) · [Compactação (chinês)](docs/context-threshold.md) · [Testes de compatibilidade (chinês)](docs/compatibility.md) · [Catálogo de modelos assinado](https://github.com/OpenVulcan/openvulcan-models)

Contribuições de código e traduções são bem-vindas. Ao relatar um problema em [GitHub Issues](https://github.com/OpenVulcan/dsh-openvulcan/issues), inclua as versões do DSH e do plugin, o cliente e as etapas para reproduzi-lo. Remova credenciais e dados pessoais antes de enviar.

## Licença

[MIT](LICENSE) · [Avisos de terceiros](THIRD_PARTY_NOTICES.md)

Este projeto autoriza o [DSH Plugin](https://dsh-plugin.org/) a incluir este repositório no catálogo e exibir as informações do plugin em seu site.
