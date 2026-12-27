Com um assistente de IA como o Claude ou o ChatGPT, é possível trabalhar com o projeto em linguagem corrente: fazer perguntas sobre culturas e séries, pedir sugestões de canteiros ou pedir-lhe que crie séries planeadas. O assistente liga-se através do Model Context Protocol (MCP), uma norma aberta para este tipo de ligação. O OpenFarmPlanner não executa um modelo de IA próprio; o modelo pertence ao assistente que é ligado.

## O que um assistente pode fazer

- **Ler:** consultar e pesquisar as culturas, a biblioteca de culturas, as explorações, parcelas, canteiros, épocas, séries, tarefas, fornecedores e sementes do projeto.
- **Verificar:** sugerir canteiros adequados com área livre e verificar a rotação de culturas e os períodos.
- **Alterar:** consoante as permissões, criar e editar culturas, adotar entradas da biblioteca de culturas e criar e alterar séries planeadas.

Uma ligação aplica-se aos projetos selecionados, cada um com a sua própria permissão. Com vários projetos ligados, o assistente indica o projeto em cada pedido; pode consultar quais estão ligados. Pode ler as definições do projeto (região, moeda, dimensões predefinidas dos canteiros, padrão de época e regras das sementeiras sucessivas), mas não alterá-las. Os membros, os convites, as definições da conta e a administração do projeto ficam fechados aos assistentes.

## Ligar

O endereço do servidor encontra-se em **Definições da conta → Acesso à API**, junto a **URL do servidor MCP**, por exemplo `https://openfarmplanner.org/api/mcp`.

1. Adicione no assistente um conector personalizado com este endereço. No Claude Code basta este comando:

   ```
   claude mcp add --transport http openfarmplanner https://openfarmplanner.org/api/mcp
   ```

2. O assistente abre o início de sessão do OpenFarmPlanner. Inicie sessão, se ainda não o tiver feito.
3. Em **Selecionar projetos**, escolha os projetos e as **Permissões** de cada um. **Leitura** está pré-selecionada; havendo apenas um projeto, este já está selecionado. Com **Adicionar automaticamente os novos projetos que eu criar**, os projetos criados mais tarde são adicionados com **Leitura**; os projetos para os quais receber um convite não.
4. Confirme com **Permitir acesso**. **Recusar** cancela; nesse caso, não são transferidos dados.

Os programas que não suportam este início de sessão podem utilizar em alternativa um token de API, criado na mesma página.

## Permissões

| Permissão | O que o assistente pode fazer |
| --- | --- |
| **Leitura** | Ler os dados do projeto e executar verificações. Não pode alterar nada. |
| **Leitura e escrita** | Além disso, criar e editar culturas, adotar entradas da biblioteca de culturas, importar culturas e criar e alterar séries planeadas. |
| **Leitura, escrita e eliminação** | Além disso, eliminar e restaurar culturas. |

Escolha a permissão mais reduzida que seja suficiente para as perguntas. Os projetos e as permissões podem ser alterados mais tarde sem voltar a ligar o assistente (ver abaixo).

### Séries

Com **Leitura e escrita**, um assistente ligado pode criar séries planeadas em épocas existentes, no máximo 50 de cada vez. Antes disso vê as mesmas verificações que surgem ao planear: canteiros adequados com área livre, rotação de culturas e períodos. Se um canteiro estiver demasiado cheio, nada é criado; os avisos de rotação ou de período não bloqueiam. Nas séries planeadas pode alterar o canteiro, a data de plantação, as datas de colheita previstas, o tipo de cultivo, o método de cultivo, a área e as notas, desde que a série não tenha mudado desde que a leu; a área do canteiro é sempre verificada. As séries com trabalhos registados, plantas individuais ou uma área desenhada só podem ser alteradas manualmente. Um assistente não cria épocas, datas reais nem histórico, e não elimina séries. Cada chamada aparece no **Histórico de versões** como uma única entrada com o nome do utilizador e a ligação (por exemplo «Por Martin através de Claude») e pode ser anulada aí num só passo.

### Fila de moderação

Quem modera a biblioteca de culturas vê também, ao ligar, a opção **Ler a fila de moderação**. A opção está desativada e aplica-se a toda a ligação, independentemente das permissões dos seus projetos. O assistente pode então listar e abrir as contribuições pendentes para uma revisão técnica: valores propostos e atuais, fontes, possíveis duplicados e decisões anteriores. Não pode aprovar, rejeitar nem fundir nada; a decisão é tomada na aplicação. Os nomes e os níveis de confiança de contribuidores e moderadores não são transmitidos, nem as notas: os contribuidores aparecem apenas como «contributor_1», «contributor_2», etc., juntamente com o idioma definido explicitamente (ou vazio se não houver nenhum guardado), e quando existe uma nota, o assistente remete para a aplicação. O acesso é ativado ou desativado em **Editar ligação**; termina assim que deixar de ter funções de moderação.

Com o acesso à fila ativo, é também possível ativar **Adicionar sugestões de decisão** (também em **Editar ligação**; desativar o acesso à fila termina também esta opção). O assistente pode então adicionar uma sugestão a uma contribuição pendente: aprovar, rejeitar ou incerta, com um motivo breve e, opcionalmente, fontes, uma decisão por grupo de campos e um rascunho dos comentários. Quando uma sugestão de aprovação deixa de fora pelo menos um grupo de campos, a aplicação mostra-a como **Sugestão da IA: Aprovar parcialmente**; na aprovação em conjunto, aprovações parciais, rejeições e sugestões incertas atuais começam desmarcadas. Uma nova sugestão substitui a anterior. A sugestão não altera a contribuição nem envia notificações; quem a enviou nunca a vê. Aprovar e rejeitar só é possível na aplicação. Ao utilizar uma sugestão de rejeição com **Usar a sugestão da IA**, todos os grupos de campos rejeitáveis individualmente passam a **Não aplicar** e **Rejeitar** torna-se o botão em destaque; voltar a pôr um grupo em **Aplicar** repõe o destaque habitual. Se depois decidir contra a sugestão aplicada mantendo o rascunho dos comentários inalterado, a aplicação pede confirmação (**Editar comentários** ou **Enviar na mesma**). Se a sugestão tiver sido atualizada entretanto, o primeiro clique mostra a nova versão com um aviso e o segundo preenche o formulário. Após uma aprovação individual total o parcial no navegador (não em aprovações em lote, pacotes de alterações confirmados, restauros de versão ou correções de espécie), pode anular a decisão durante 12 segundos com **Anular**; a notificação fica retida até lá e uma aprovação anulada deixa de contar para as estatísticas das sugestões.

### Preparar alterações à biblioteca de culturas (token de API)

Se modera a biblioteca de culturas, ao criar um token de API com **Leitura e escrita** ou mais pode ativar **Preparar alterações à biblioteca de culturas**. Um token assim precisa de uma data de validade dentro de, no máximo, 365 dias (90 dias vêm pré-selecionados); é válido até ao fim desse dia e uma notificação na aplicação avisa sete dias antes de expirar. Uma ferramenta pode então editar entradas da biblioteca, corrigir a espécie cultivada de uma entrada e ler as suas **Versões**. Nada é publicado: todas as alterações de um token são reunidas num pacote no topo de **Contribuições para a biblioteca de culturas**, e as respostas à ferramenta indicam que a alteração aguarda confirmação. Qualquer moderador, incluindo o próprio, abre o pacote com **Rever tudo**, vê os valores antigos e novos com as suas fontes, pode desmarcar alterações individuais e aplica as restantes com **Confirmar tudo**. Alterações em conflito ou desatualizadas, valores protegidos, revistos ou curados e perguntas em aberto ficam no pacote com o respetivo motivo e são decididos um a um. **Descartar** retira as alterações restantes do seu próprio pacote. Em **Versões** vê através de que token chegou uma alteração, quem a preparou e quem a confirmou. Entregue o token apenas a ferramentas em que confia; deixa de funcionar assim que deixa de moderar.

Com um token destes, uma ferramenta também pode criar e editar **Alterações de espécies cultivadas** como rascunho, atribuir os seus registos e ler a pré-visualização, sem ver os nomes de outros projetos. **Aplicar**, **Anular alteração** e **Descartar rascunho** ficam na aplicação.

## Desligar

Em **Definições da conta → Acesso à API**, **Ligações MCP (OAuth)** apresenta cada ligação com os respetivos projetos e permissões. **Editar** abre **Editar ligação**: aí alteram-se os projetos, as permissões e a adição automática de novos projetos; **Guardar** aplica-se a partir do pedido seguinte do assistente. Ao conceder mais do que antes, aparece o mesmo aviso sobre a transferência de dados que ao ligar. **Revogar** termina uma ligação de imediato; depois disso, o assistente deixa de ter acesso a qualquer um dos seus projetos. Quem for removido de um projeto ou o abandonar perde automaticamente o acesso a esse projeto; os outros projetos da ligação continuam ligados.

## Proteção de dados

Os dados dos projetos selecionados são transferidos para o assistente ligado e para o seu fornecedor dentro da permissão concedida para cada um. Os endereços de e-mail dos outros membros do projeto não fazem parte: os membros aparecem apenas com o nome. O fornecedor trata os dados segundo a sua própria política de privacidade; os pormenores constam da nossa política de privacidade.

## Perguntas de exemplo

- «Que culturas estão em que canteiros na época de 2027?»
- «Que canteiros ainda têm espaço para 200 plantas de alface em maio?»
- «Verifica a rotação se eu puser batatas no canteiro 3.»
- «Existe beterraba na biblioteca de culturas? Adota-a no meu projeto.»
- «Cria três séries de rabanetes com duas semanas de intervalo na época de 2027.»

## Detalhes técnicos

A [documentação técnica do MCP](https://github.com/OpenFarmPlanner/planner/blob/main/docs/mcp.md) descreve os pontos de acesso, o início de sessão e todas as ferramentas.
