Em **As minhas culturas** mantém as culturas que cultiva, com as suas propriedades principais: espaçamentos, tempos de cultivo, viveiro, densidade de sementeira e rendimentos. As séries, o calendário de cultivo e as necessidades de sementes e de plantas de viveiro calculam com estes dados.

## Culturas e variedades

1. Adicione uma cultura com o ícone de mais ou obtenha-a na [biblioteca de culturas](manual:crops#biblioteca-de-culturas).
2. Selecione uma cultura na lista para ver e editar os detalhes.
3. Adicione **variedades** a uma cultura. O que não for indicado numa variedade é obtido da cultura.

O menu da cultura oferece mais ações, como versões, exportação ou eliminação.

## Períodos sazonais

Os períodos de **viveiro**, **sementeira direta** e **transplantação** indicam os decêndios ou as semanas de calendário habituais do ano. Servem de orientação no planeamento das séries.

- Um período pode ser limitado a um ambiente de cultivo: ar livre, túnel ou estufa. As séries em parcelas com esse ambiente usam então esses períodos; as restantes, os gerais.
- A **duração da colheita** conta os dias entre o início e o fim da colheita de uma série.

## Rotação de culturas e consociação

Em **Propriedades da rotação de culturas** define a **família botânica** e o **intervalo de rotação**. O seletor abrange todas as famílias aceites de plantas vasculares: as famílias comuns aparecem primeiro e é possível pesquisar pelo nome local ou científico. O intervalo de rotação é o número de anos sem essa família botânica no mesmo canteiro. Sem valor próprio, aplica-se o valor predefinido da família botânica; se uma família não tiver valor predefinido, o intervalo de rotação permanece sem valor até ser indicado um valor próprio.

O planeamento usa os bons e maus vizinhos de uma cultura para verificar a consociação no mesmo canteiro. Um vizinho pode apontar para uma cultura específica, um **grupo de espécies** marcado (por exemplo, «Tomate (todas as espécies cultivadas)» para todas as espécies de tomate), uma família botânica inteira ou texto livre. Quando várias regras coincidem no mesmo canteiro, prevalece a mais específica: cultura específica sobre grupo de espécies e este sobre família botânica. Na importação de folhas de cálculo, um nome que corresponda a um grupo de espécies marcado é associado diretamente a esse grupo. Os grupos de espécies marcados não são disponibilizados ao publicar novas entradas na biblioteca; os moderadores gerem a marcação (incluindo pré-visualização e divisão das consociações dependentes ao removê-la) na gestão de espécies cultivadas.

## Culturas perenes

- Em **Planeamento temporal**, os valores de **Cultura de ciclo único** (incluindo os períodos sazonais de colheita) e de **Cultura permanente** aparecem em separadores próprios; em culturas anuais e bienais sem valores permanentes nem predefinido permanente, os separadores ficam ocultos. Mudar de separador não altera o valor predefinido: apenas **Usar como predefinido** define como são planeadas as novas séries, enquanto as séries existentes mantêm o seu tipo e ao guardar preservam-se os valores de ambos os separadores. As variedades herdam o predefinido da sua cultura e podem voltar a ele após uma escolha própria. Na biblioteca de culturas, **Usar como recomendação** define ou remove o **Tipo de planeamento recomendado**, usado como valor inicial na importação. O **Ciclo de vida** (anual, bienal, vivaz) é apenas uma informação botânica.
- Se um período de colheita terminar antes de começar, continua no ano seguinte.
- Os **anos até à primeira colheita** contam a partir da transplantação. Zero ou um campo vazio permite colher a partir da data de transplantação.
- Planeie árvores e arbustos como plantas individuais na [vista gráfica](manual:graphic).

## Modelos de tarefas e tarefas recorrentes

Em **Modelos de tarefas** numa cultura define operações culturais pontuais ou periódicas que são criadas automaticamente como tarefas individuais na **Visão geral** para cada série dessa cultura:

1. Escolha **Adicionar modelo** na cultura e introduza um **Título** e uma descrição opcional.
2. Escolha o **Evento de referência** (**Iniciar viveiro**, **Sementeira direta**, **Transplantação**, **Iniciar colheita** ou **Terminar colheita**) e o **Desfasamento em dias** (valores negativos ficam antes do evento, positivos depois, de −3650 a 3650 dias).
3. Para trabalhos repetidos — como monda ou desladroamento semanal — ative **Repetir**, indique o **Intervalo em dias** e escolha em **Repetir até** se gera um **Número de tarefas** fixo (até 1000 por modelo e série) ou se repete até **Iniciar colheita** ou **Terminar colheita**.

Cada repetição é criada como uma tarefa separada que pode marcar ou reagendar de forma independente. Se eliminar um modelo mais tarde, as tarefas já concluídas e as datas alteradas manualmente mantêm-se.

## Biblioteca de culturas

A biblioteca de culturas contém culturas mantidas pela comunidade, que qualquer projeto pode usar.

- **Importar**: copia uma cultura para o projeto como cópia própria.
- **Obter da biblioteca**: quando uma cultura importada muda na biblioteca, a alteração aparece na sua cultura e pode decidir que valores adotar.
- **Fixar**: os valores próprios podem ser fixados localmente. As atualizações não os substituem.
- **Editar várias culturas**: na seleção múltipla em **As minhas culturas**, a caixa de verificação da barra de seleção seleciona ou desseleciona todas as culturas visíveis; uma cultura sem entrada geral própria mostra se as suas variedades estão selecionadas. **Obter da biblioteca** abre uma única janela de confirmação para todas as culturas selecionadas com atualizações pendentes. As atualizações seguras e os valores em falta aplicam-se automaticamente, também quando uma variedade até agora só obtinha o valor da sua cultura; os valores que a biblioteca nunca teve mantêm-se inalterados. Os valores fixados localmente mantêm-se protegidos e, em caso de conflito, escolhe-se uma estratégia global ou decide-se individualmente. **Eliminar** e **Usar a cor da cultura** em **Mais ações** também atuam sobre a seleção.
- **Partilhar**: **Partilhar na biblioteca** publica uma cultura própria ou as suas melhorias. Consoante o tipo de alteração, o que é partilhado aparece diretamente na biblioteca ou após revisão pela moderação (ver [Publicação direta, análise e níveis de contribuição](manual:crops#publicacao-direta-analise-e-niveis-de-contribuicao)). A decisão chega como notificação, com os comentários da moderação, se os houver. A moderação também pode aplicar só uma parte dos seus valores; a notificação indica então o que foi aplicado e o que não foi. Apenas a duração de crescimento é obrigatória para publicar (nas culturas perenes basta a janela anual de colheita); se faltar, preencha-a diretamente no diálogo de publicação; é guardada também na cultura ao publicar. Se a espécie cultivada já tiver um nome de variedade semelhante (por exemplo «Nantaise 2» e «Nantaise 2/Milan») ou se a variedade tiver o nome da espécie cultivada, o diálogo de publicação assinala-o: pode ligar-se à entrada existente ou explicar, opcionalmente, porque é que a variedade é distinta. A sugestão não bloqueia nada, mas a moderação revê sempre a variedade.
- **Contribuir**: quando uma cultura ligada difere da sua entrada, **Contribuir para a biblioteca** permite escolher os valores a partilhar. Todos os outros valores ficam apenas no projeto. Os valores que uma variedade apenas obtém da sua cultura não são partilhados como valores da variedade; a biblioteca completa-os a partir da entrada geral. Se continuar a editar uma cultura enquanto a sua proposta aguarda revisão, **Atualizar proposta** atualiza essa única proposta aberta sem criar duplicados, e os valores inalterados não são enviados.
- **As minhas contribuições**: através do botão **As minhas contribuições** no topo da biblioteca de culturas (também acessível a partir das notificações de contribuição e da etiqueta **Proposta em análise**), consultam-se todas as contribuições próprias com o respetivo estado, diferenças de campos, decisão por campo e comentário da moderação. As contribuições pendentes podem ser retiradas mediante confirmação. Para retirar uma entrada que publicou, abra-a na biblioteca de culturas e escolha **Mais ações** → **Retirar da biblioteca**; pode voltar a publicá-la mais tarde a partir da sua cultura. Quando uma entrada é retirada da biblioteca de culturas, as propostas pendentes associadas encerram automaticamente (as próprias como **Retirada** e as de outros contribuidores como **Encerrada** com notificação). Os administradores do projeto podem ainda mudar em modo de só leitura para **Contribuições deste projeto**; as contribuições feitas noutros projetos permanecem privadas. Com **Voltar à biblioteca de culturas** no topo da vista regressa-se.
- **Fontes e proteção**: os valores com fonte, revisão ou proteção apresentam ao lado um pequeno ícone de estado (livro para fonte indicada, emblema verificado para revisto/curado, cadeado para protegido); clicar ou tocar abre a fonte, o estado, a nota e o âmbito opcional. Os valores protegidos (incluindo os que uma variedade herda da entrada geral) só podem ser alterados através de uma proposta revista; alterar um valor nunca transfere automaticamente uma fonte antiga para um novo valor. Ao publicar, sincronizar ou ligar com partilha de valores, pode indicar com um toque, em **Indicar uma fonte (opcional)**, de onde vêm os valores (experiência própria, literatura / ficha, fornecedor de sementes ou outra) e acrescentar, se quiser, um título e uma ligação; com **Adicionar fonte para valores específicos** indica outra fonte para os valores escolhidos. A sua fonte aparece sem nome enquanto não definir um nome público; fazê-lo é opcional, nunca altera se os valores são publicados diretamente ou enviados para revisão e mantém-se por rever até confirmação da moderação. Os moderadores gerem o estado, as fontes e a proteção por grupo de campos em **Fontes e proteção** ou durante a revisão de propostas.
- **Aprovar em conjunto**: na página de moderação, os moderadores filtram as contribuições pendentes por pessoa, tipo, cultura e data de envio, selecionam-nas com as caixas de verificação (a caixa do cabeçalho seleciona todas as mostradas) e abrem um resumo com **Aprovar contribuições selecionadas**. São aprovadas no máximo 50 de cada vez e só as contribuições sem decisões pendentes, cada uma no estado mostrado. As contribuições com conflitos, valores protegidos, outras propostas pendentes ou sem estado de partida ficam pendentes para revisão individual. O resultado indica para cada contribuição se foi aprovada, ignorada ou falhada. A lista indica cada contribuição pela espécie de cultura no teu idioma; se o nome guardado for diferente, uma linha pequena **Original:** mostra o nome e o idioma. O filtro Cultura agrupa as contribuições da mesma espécie em todos os idiomas.
- **Anular ou reabrir uma rejeição**: se uma contribuição for rejeitada por engano na revisão individual, clicar logo de seguida em **Anular** na faixa de confirmação devolve a contribuição (incluindo o rascunho oculto de uma nova ficha) ao estado pendente e evita enviar uma notificação de rejeição enganosa. Quando a faixa já tiver fechado, mude a lista de contribuições para **Rejeitadas** e clique em **Reabrir** para a devolver a **Pendentes** sem enviar nova notificação (qualquer notificação de rejeição ainda por ler é removida silenciosamente).
- **Mensagens sobre contribuições**: se a moderação precisar de mais informações antes de decidir, usa **Fazer uma pergunta** na janela de revisão; a contribuição continua pendente e mantém o seu lugar na lista, e a respetiva linha mostra **Pergunta pendente**. A pergunta chega com o seu texto como notificação e a resposta é dada em **As minhas contribuições**, na contribuição, com **Responder** (também depois de uma decisão, mesmo sem comentário). A conversa mostra perguntas, respostas e o comentário da moderação por ordem cronológica; só quem enviou a contribuição e a moderação a veem. Uma resposta não altera o estado nem os valores. As mensagens são texto simples com no máximo 2000 caracteres e não podem ser editadas nem eliminadas; após cinco mensagens seguidas, a moderação responde primeiro. Nas contribuições retiradas, encerradas ou fundidas, a conversa é só de leitura. Os moderadores encontram as contribuições com resposta assinaladas com **Resposta recebida** e na vista **Novas respostas**, onde respondem, usam **Marcar como tratado** ou reabrem uma contribuição rejeitada com **Reabrir**. As contribuições com uma pergunta pendente ou uma nova resposta não são aprovadas em conjunto.

Só os moderadores podem editar diretamente as entradas da biblioteca. Os restantes contribuem a partir das suas próprias culturas; para eles, o botão **Editar** fica desativado.

Cada alteração na biblioteca fica guardada como versão. Em **Discussões** pode falar sobre uma entrada com outras pessoas.

> O ícone junto a uma cultura mostra o estado: ainda não partilhada, atualizada, versão mais recente na biblioteca, diferente da biblioteca ou a aguardar aprovação.

### Publicação direta, análise e níveis de contribuição

As contribuições a partir de culturas próprias são avaliadas por grupo coerente de campos. Uma mesma contribuição pode assim dividir-se automaticamente: as partes de baixo risco aparecem de imediato na biblioteca, enquanto os restantes valores aguardam reunidos numa única proposta para análise da moderação.

**Para quem contribui — o que é publicado diretamente e o que é analisado primeiro:**

- **Publicada diretamente** (no navegador no nível **Padrão**):
  - valores realmente em falta em grupos de campos de baixo risco (como distâncias, duração da cultura e da colheita, dados de germinação e estratificação, necessidades de nutrientes, exposição solar adequada e necessidade de água, resistência ao frio, tipo de sementes, peso por unidade ou molho e peso de mil sementes);
  - um valor de variedade igual ao que já é herdado da entrada geral da cultura;
  - novas variedades sem conflitos e novas entradas gerais para espécies cultivadas oficiais (incluindo uma variedade publicada juntamente com a sua nova entrada geral);
  - alterações ou remoções de valores próprios em grupos de baixo risco numa entrada própria publicada enquanto mais ninguém depender dela (sem ligações de outros projetos, sem versões nem alterações aprovadas de outras contas, sem valores revistos ou curados e, numa entrada geral, sem variedades publicadas por outra conta).
- **Analisada primeiro pela moderação:**
  - alterações a valores existentes em entradas usadas por outras pessoas, bem como valores de variedade que substituem um valor herdado da entrada geral;
  - remoção de valores em entradas usadas por outras pessoas;
  - valores protegidos (incluindo valores protegidos herdados);
  - texto livre, saúde das plantas (pragas e doenças), bons e maus vizinhos, tipos de cultivo, ciclo de vida e quantidades fora dos grupos de baixo risco (por exemplo rendimento ou quantidade de sementes);
  - espécies cultivadas propostas (ainda não aprovadas), possíveis duplicados ou nomes de variedade ambíguos (como um nome semelhante ou o nome da espécie cultivada);
  - contribuições enviadas através de um token de API ou de um assistente de IA declarado. Indicar uma fonte não altera se os valores são publicados diretamente ou enviados para análise.
- **Estados em As minhas contribuições:** **Publicada diretamente** (*Não analisada pela moderação*) fica logo visível na biblioteca, mas a moderação pode revê-la, revertê-la ou remover a entrada mais tarde. **Revertida** indica que a moderação reverteu uma contribuição publicada diretamente (alterações posteriores de outras pessoas mantêm-se); nesse caso chega uma notificação. **Em análise** aguarda decisão e pode ser retirada até lá. **Aprovada**, **Parcialmente aprovada** e **Rejeitada** mostram a decisão da moderação juntamente com eventuais comentários. **Retirada**, **Encerrada** e **Fundida** assinalam propostas retiradas pelo próprio utilizador, encerradas automaticamente ou fundidas noutra entrada. Quando uma contribuição é dividida, ambas as partes ligam-se entre si.

**Níveis de contribuição:**

- **Padrão**: o nível predefinido de todas as contas. Aplicam-se as regras acima.
- **De confiança**: atribuído apenas manualmente por moderadores; não existe promoção automática com base na antiguidade, atividade ou número de contribuições. As contas **De confiança** podem ainda alterar diretamente valores não protegidos, adicionar tipos de cultivo e remover valores próprios nas suas próprias entradas sem uso. Valores protegidos, remoções em entradas usadas, alterações de nome ou identidade, possíveis duplicados e espécies cultivadas propostas continuam a aguardar análise. O nível **De confiança** nunca concede direitos de moderação nem ativa o botão **Editar**.
- **Níveis restritos**: os moderadores podem exigir análise prévia para todas as contribuições de uma conta (**Análise obrigatória**) ou bloquear as contribuições para a biblioteca (**Contribuições bloqueadas**). Os projetos próprios, importações e culturas privadas nunca são afetados.

**Para moderadores:**

Na página de moderação (**Moderar biblioteca de culturas**, apenas no navegador — nunca através de tokens de API), os moderadores gerem as contribuições publicadas diretamente e os níveis de contribuição:

- **Publicadas diretamente (lista recente):** mostra as contribuições publicadas sem análise prévia, filtráveis por estado, estado de leitura, tipo, cultura ou variedade, contribuidor, intervalo de datas e denúncias abertas. Marcar linhas como **Vista** apenas regista que um moderador as consultou; não constitui aprovação nem validação.
- **Reverter uma contribuição publicada diretamente:** **Reverter** abre primeiro uma pré-visualização. Nas edições, apenas os grupos de campos que ainda apresentam o valor contribuído voltam ao valor e à fonte anteriores; os grupos alterados posteriormente permanecem intactos e surgem como conflito. Uma nova entrada publicada diretamente pode ser removida com **Remover entrada** (as culturas de projeto ligadas mantêm-se como culturas próprias), desde que não dependam dela versões posteriores, variedades publicadas nem propostas emparelhadas pendentes. Quem contribuiu recebe uma notificação.
- **Alterar o nível de contribuição:** através de **Gerir nível** numa contribuição ou na lista **Níveis de contribuição** em **Regras de contribuição** (que apresenta todas as contas com um nível diferente de **Padrão**), abre-se o diálogo **Nível de contribuição** de uma conta. Selecione o novo nível, indique um **Motivo** objetivo relacionado com as contribuições (visível apenas pela moderação, sem dados privados) e confirme com **Guardar nível**; **Substituir motivo** atualiza apenas a justificação sem alterar o nível. A alteração produz efeito a partir da contribuição seguinte. Não é possível alterar o próprio nível, e alterar o nível de outro moderador ou administrador requer um administrador da biblioteca. As decisões e motivos substituídos são eliminados no máximo seis meses após a substituição.
- **Interruptor de emergência em Regras de contribuição:** o interruptor **Publicação direta para contas padrão** permite suspender a publicação direta mediante indicação de um motivo (**Suspender**). A partir desse momento, todas as contribuições de contas padrão aguardam análise; as entradas já publicadas mantêm-se ativas, enquanto as contas **De confiança** e os moderadores continuam normalmente. Utilize **Retomar** (também com motivo) para voltar a ativar a publicação direta.

## Importar e exportar culturas

**Importar/Exportar** troca culturas como folha de cálculo. Os pormenores estão em [Importação e exportação](manual:import-and-export).
