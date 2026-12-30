Em **As minhas culturas** mantém as culturas que cultiva, com as suas propriedades principais: espaçamentos, tempos de cultivo, viveiro, densidade de sementeira e rendimentos. As séries, o calendário de cultivo e as necessidades de sementes e de plantas de viveiro calculam com estes dados.

## Culturas e variedades

1. Adicione uma cultura com o ícone de mais ou obtenha-a na [biblioteca de culturas](manual:crops#biblioteca-de-culturas).
2. Selecione uma cultura na lista para ver e editar os detalhes.
3. Adicione **variedades** a uma cultura. O que não for indicado numa variedade é obtido da cultura.

O menu da cultura oferece mais ações, como versões, exportação ou eliminação.

## Períodos sazonais

Os períodos de **viveiro**, **sementeira direta** e **transplantação** indicam os decêndios ou as semanas de calendário habituais do ano. Servem de orientação no planeamento das séries.

- Os períodos de **Colheita** aparecem no fim no formulário. Se este tiver os separadores **Cultura de ciclo único** e **Cultura permanente**, estão no separador **Cultura de ciclo único**.
- Um período pode ser limitado a um ambiente de cultivo: ar livre, túnel ou estufa. As séries em parcelas com esse ambiente usam então esses períodos; as restantes, os gerais.
- A **duração da colheita** conta os dias entre o início e o fim da colheita de uma série.

## Métodos de cultivo

Se cultiva uma cultura de várias formas, por exemplo cebolas de semente e de bolbilho, adicione um método para cada uma na página da cultura, na secção **Métodos de cultivo**, com **Adicionar método de cultivo**.

- Cada método tem um nome, um **Tipo de cultivo** e as suas próprias durações, distâncias e períodos sazonais. Um campo vazio usa o valor da cultura, mostrado a cinzento no campo.
- Com **Editar** altera um método. No menu ao lado pode escolher **Duplicar**, por exemplo como ponto de partida para um método semelhante, movê-lo ou escolher **Eliminar**. As séries com um método eliminado voltam a usar os valores da cultura.
- As variedades usam os métodos de cultivo da sua cultura; edita-os na cultura.
- Numa [série](manual:planting-plans) escolhe o método cujos valores ela usa.
- A secção mostra cada método com os seus valores e os seus períodos no ano.

## Rotação de culturas e consociação

Em **Propriedades da rotação de culturas** define a **família botânica** e o **intervalo de rotação**. O seletor abrange todas as famílias aceites de plantas vasculares: as famílias comuns aparecem primeiro e é possível pesquisar pelo nome local ou científico. O intervalo de rotação é o número de anos sem essa família botânica no mesmo canteiro. Sem valor próprio, aplica-se o valor predefinido da família botânica; se uma família não tiver valor predefinido, o intervalo de rotação permanece sem valor até ser indicado um valor próprio.

O planeamento usa os bons e maus vizinhos de uma cultura para verificar a consociação no mesmo canteiro. Um vizinho pode apontar para uma cultura específica, um **grupo de espécies** marcado (por exemplo, «Tomate (todas as espécies cultivadas)» para todas as espécies de tomate), uma família botânica inteira ou texto livre. Quando várias regras coincidem no mesmo canteiro, prevalece a mais específica: cultura específica sobre grupo de espécies e este sobre família botânica. Na importação de folhas de cálculo, um nome que corresponda a um grupo de espécies marcado é associado diretamente a esse grupo. Os grupos de espécies marcados não são disponibilizados ao publicar novas entradas na biblioteca. No editor, um nome escrito só é associado ao sair do campo, premir Enter ou guardar; por baixo de um grupo de espécies selecionado são indicadas as espécies cultivadas que inclui.

## Culturas perenes

- Em **Planeamento temporal**, os valores de **Cultura de ciclo único** (incluindo os períodos sazonais de colheita) e de **Cultura permanente** aparecem em separadores próprios; em culturas anuais e bienais sem valores permanentes nem predefinido permanente, os separadores ficam ocultos. Mudar de separador não altera o valor predefinido: apenas **Usar como predefinido** define como são planeadas as novas séries, enquanto as séries existentes mantêm o seu tipo e ao guardar preservam-se os valores de ambos os separadores. As variedades herdam o predefinido da sua cultura e podem voltar a ele após uma escolha própria. Na biblioteca de culturas, **Usar como recomendação** define ou remove o **Tipo de planeamento recomendado**, usado como valor inicial na importação. O **Ciclo de vida** (anual, bienal, vivaz) é apenas uma informação botânica.
- Se um período de colheita terminar antes de começar, continua no ano seguinte.
- Os **anos até à primeira colheita** contam a partir da transplantação. Zero ou um campo vazio permite colher a partir da data de transplantação.
- Planeie árvores e arbustos como plantas individuais na [vista gráfica](manual:graphic).

## Modelos de tarefas e tarefas recorrentes

As tarefas de viveiro, sementeira, transplantação e início da colheita são criadas automaticamente a partir das datas planeadas de cada série. Não adicione modelos para elas, caso contrário aparecem em duplicado.

Em **Modelos de tarefas** numa cultura define operações culturais pontuais ou periódicas que são criadas automaticamente como tarefas individuais na **Visão geral** para cada série dessa cultura:

1. Escolha **Adicionar modelo** na cultura e introduza um **Título** e uma descrição opcional.
2. Em **Repetir**, escolha **Uma vez**, **Todos os anos** (em culturas plurianuais ou com valores plurianuais) ou **A cada … dias**.
3. Escolha o **Evento de referência** (**Iniciar viveiro**, **Sementeira direta**, **Transplantação**, **Iniciar colheita** ou **Terminar colheita**) e o **Desfasamento em dias** (valores negativos ficam antes do evento, positivos depois, de −3650 a 3650 dias). Com **Todos os anos**, pode também selecionar **Data no ano** (dia e mês sem desfasamento, p. ex. para a poda de inverno).
4. Com **A cada … dias**, indique o **Intervalo em dias** e escolha em **Repetir até** se gera um **Número de tarefas** fixo (até 1000 por modelo e série) ou se repete até **Iniciar colheita** ou **Terminar colheita**.

Cada repetição é criada como uma tarefa separada na época da sua data limite e pode ser marcada ou reagendada de forma independente. Nas culturas plurianuais, os modelos anuais seguem a janela de colheita de cada época, o aniversário ou a data escolhida no ano até à data de remoção. Em plantações plurianuais existentes, os modelos anuais e os modelos «Uma vez» ligados à janela anual de colheita não adicionam tarefas em atraso para datas passadas ao criar, editar ou eliminar um modelo nem ao atualizar a série. Se eliminar um modelo mais tarde, as tarefas já concluídas e as datas alteradas manualmente mantêm-se.

## Biblioteca de culturas

A biblioteca de culturas contém culturas mantidas pela comunidade, que qualquer projeto pode usar.

- **Importar**: copia uma cultura para o projeto como cópia própria.
- **Obter da biblioteca**: quando uma cultura importada muda na biblioteca, a alteração aparece na sua cultura e pode decidir que valores adotar.
- **Importar várias culturas**: selecione várias culturas na biblioteca e escolha **Importar**. A pré-visualização mostra primeiro o que exige uma decisão (**Rever**), depois as culturas prontas e as já ligadas. As variedades ficam recolhidas sob a respetiva cultura. **Para todas** define a ação; em cada linha pode escolher **Associar**, **Importar uma vez** ou **Ignorar**. **Escolher valores** define que valores vêm da biblioteca e **Repor a pré-seleção** anula essa escolha.
- **Correções de espécie cultivada na biblioteca**: quando a moderação passa registos para outra espécie cultivada (por exemplo, quando «Alface» é dividida em «Alface repolhuda» e «Alface romana»), decide-se na revisão se as culturas associadas acompanham, incluindo as publicadas pelo projeto; só uma simples substituição as altera automaticamente (ver abaixo). É enviada uma notificação por projeto; abre **Rever alterações de espécie cultivada**, tal como o botão **Rever espécie cultivada** numa cultura afetada. Para cada cultura, escolha a espécie cultivada sugerida ou outra, **Manter** ou **Decidir mais tarde**; **Aplicar todas as sugestões** marca todas as sugestões de uma vez. A cultura pode ser renomeada ao mesmo tempo, uma variedade passa a herdar da cultura da nova espécie cultivada (obtida da biblioteca se o projeto não a tiver) e uma cultura leva consigo as suas variedades. Se variedades por rever ficassem sem a sua cultura, a revisão mostra que valores perdem e é necessário decidir também sobre elas. **Aplicar** guarda primeiro um ponto de restauro; **Anular** na mensagem seguinte repõe tudo; se entretanto foram adicionadas ou editadas variedades cujos valores herdados podem assim mudar, uma caixa de diálogo indica-as antes para confirmares. Enquanto for diferente da do registo, **Obter da biblioteca** não adota um nome novo. Quando a biblioteca apenas substitui uma espécie cultivada por outra, as culturas associadas são alteradas automaticamente se todo o seu grupo puder acompanhá-la sem perguntas; o nome mantém-se. A notificação indica-o e um administrador pode anulá-lo no histórico de versões. Com **Confirmar sempre primeiro as alterações da biblioteca de culturas** nas definições do projeto (**Planeamento de culturas**), também isto passa primeiro pela revisão. Se a moderação tiver removido da biblioteca o registo associado, a cultura mostra **Registo substituído** e a dica indica as espécies cultivadas que o substituem; se abrir o registo antigo na biblioteca de culturas, há botões que levam aos novos registos. Uma espécie cultivada juntada ou substituída deixa de ser proposta ao escolher a espécie de uma nova cultura; as culturas existentes mantêm-na e continua a ser possível acrescentar variedades a essa cultura.
- **Fixar**: os valores próprios podem ser fixados localmente. As atualizações não os substituem.
- **Editar várias culturas**: na seleção múltipla em **As minhas culturas**, a caixa de verificação da barra de seleção seleciona ou desseleciona todas as culturas visíveis; uma cultura sem entrada geral própria mostra se as suas variedades estão selecionadas. **Obter da biblioteca** abre uma única janela de confirmação para todas as culturas selecionadas com atualizações pendentes. As atualizações seguras e os valores em falta aplicam-se automaticamente, também quando uma variedade até agora só obtinha o valor da sua cultura; os valores que a biblioteca nunca teve mantêm-se inalterados. Os valores fixados localmente mantêm-se protegidos e, em caso de conflito, escolhe-se uma estratégia global ou decide-se individualmente. **Eliminar** e **Usar a cor da cultura** em **Mais ações** também atuam sobre a seleção.
- **Partilhar**: **Partilhar na biblioteca** publica uma cultura própria ou as suas melhorias. Consoante o tipo de alteração, o que é partilhado aparece diretamente na biblioteca ou após revisão pela moderação (ver [Publicação direta, análise e níveis de contribuição](manual:crops#publicacao-direta-analise-e-niveis-de-contribuicao)). A decisão chega como notificação, com os comentários da moderação, se os houver. A moderação também pode aplicar só uma parte dos seus valores; a notificação indica então o que foi aplicado e o que não foi. Apenas a duração de crescimento é obrigatória para publicar (nas culturas perenes basta a janela anual de colheita); se faltar, preencha-a diretamente no diálogo de publicação; é guardada também na cultura ao publicar. Se a espécie cultivada já tiver um nome de variedade semelhante (por exemplo «Nantaise 2» e «Nantaise 2/Milan») ou se a variedade tiver o nome da espécie cultivada, o diálogo de publicação assinala-o: pode ligar-se à entrada existente ou explicar, opcionalmente, porque é que a variedade é distinta. A sugestão não bloqueia nada, mas a moderação revê sempre a variedade.
- **Contribuir**: quando uma cultura ligada difere da sua entrada, **Contribuir para a biblioteca** permite escolher os valores a partilhar. Todos os outros valores ficam apenas no projeto. Os valores que uma variedade apenas obtém da sua cultura não são partilhados como valores da variedade; a biblioteca completa-os a partir da entrada geral. Se continuar a editar uma cultura enquanto a sua proposta aguarda revisão, **Atualizar proposta** atualiza essa única proposta aberta sem criar duplicados, e os valores inalterados não são enviados.
- **Valores não aceites**: se a moderação aceitar apenas parte da sua contribuição ou a rejeitar, a cultura mostra, por exemplo, **2 valores não aceites**. Um clique abre a comparação: o comentário geral da moderação aparece uma vez acima da lista e as notas específicas aparecem junto ao respetivo campo. **Apenas local** está pré-selecionado e mantém o seu valor; também pode usar o valor da biblioteca ou enviar novamente o seu com **Propor novamente**, o que abre diretamente **Indicar uma fonte (opcional)**. O comentário só é visível para si e para os administradores do projeto.
- **Idioma das notas**: ao importar é copiada a descrição no seu idioma (caso contrário em inglês ou noutro idioma disponível) e esse idioma fica guardado na cultura. Ao partilhar notas alteradas é atualizada essa mesma versão linguística; as notas próprias são guardadas no seu idioma. Se as notas vieram de outro idioma de recurso e as partilhar após editar, o diálogo de sincronização pergunta se as quer adicionar como versão no seu idioma (pré-selecionado) ou melhorar a versão existente.
- **As minhas contribuições**: através do botão **As minhas contribuições** no topo da biblioteca de culturas (também acessível a partir das notificações de contribuição e da etiqueta **Proposta em análise**), consultam-se todas as contribuições próprias com o respetivo estado, diferenças de campos, decisão por campo e comentário da moderação. As contribuições pendentes podem ser retiradas mediante confirmação. Para retirar uma entrada que publicou, abra-a na biblioteca de culturas e escolha **Mais ações** → **Retirar da biblioteca**; pode voltar a publicá-la mais tarde a partir da sua cultura. Quando uma entrada é retirada da biblioteca de culturas, as propostas pendentes associadas encerram automaticamente (as próprias como **Retirada** e as de outros contribuidores como **Encerrada** com notificação). Os administradores do projeto podem ainda mudar em modo de só leitura para **Contribuições deste projeto**; as contribuições feitas noutros projetos permanecem privadas. Com **Voltar à biblioteca de culturas** no topo da vista regressa-se.
- **Fontes e proteção**: os valores com fonte, revisão ou proteção apresentam ao lado um pequeno ícone de estado (livro para fonte indicada, emblema verificado para revisto/curado, cadeado para protegido); clicar ou tocar abre a fonte, o estado, a nota e o âmbito opcional. Os valores protegidos (incluindo os que uma variedade herda da entrada geral) só podem ser alterados através de uma proposta revista; alterar um valor nunca transfere automaticamente uma fonte antiga para um novo valor. Ao publicar, sincronizar ou ligar com partilha de valores, pode indicar com um toque, em **Indicar uma fonte (opcional)**, de onde vêm os valores (experiência própria, literatura / ficha, fornecedor de sementes ou outra) e acrescentar, se quiser, um título e uma ligação; com **Adicionar fonte para valores específicos** indica outra fonte para os valores escolhidos. A sua fonte aparece sem nome enquanto não definir um nome público; fazê-lo é opcional, nunca altera se os valores são publicados diretamente ou enviados para revisão e mantém-se por rever até confirmação da moderação.
- **Mensagens sobre contribuições**: se a moderação precisar de mais informações antes de decidir, faz uma pergunta; a contribuição continua pendente e mantém o seu lugar na lista, e a respetiva linha mostra **Pergunta pendente**. A pergunta chega com o seu texto como notificação e a resposta é dada em **As minhas contribuições**, na contribuição, com **Responder** (também depois de uma decisão, mesmo sem comentário). A conversa mostra perguntas, respostas e o comentário da moderação por ordem cronológica; só quem enviou a contribuição e a moderação a veem. Numa contribuição parcialmente aprovada, a conversa inclui sempre a decisão com os campos aplicados e não aplicados, mesmo sem comentário. Uma resposta não altera o estado nem os valores. As mensagens são texto simples com no máximo 2000 caracteres e não podem ser editadas nem eliminadas; após cinco mensagens seguidas, a moderação responde primeiro. Nas contribuições retiradas, encerradas ou fundidas, a conversa é só de leitura.

Só os moderadores podem editar diretamente as entradas da biblioteca. Os restantes contribuem a partir das suas próprias culturas; para eles, o botão **Editar** fica desativado.

Cada alteração na biblioteca fica guardada como versão. Um restauro feito por quem não é moderador fica a aguardar a análise da moderação. Em **Discussões** pode falar sobre uma entrada com outras pessoas.

> O ícone junto a uma cultura mostra o estado: ainda não partilhada, atualizada, versão mais recente na biblioteca, diferente da biblioteca, valores não aceites ou a aguardar aprovação.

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

**Moderação:** como passar a moderar, analisar contribuições e deixar a função está explicado em [Moderar a biblioteca de culturas](manual:library-moderation).

## Importar e exportar culturas

**Importar/Exportar** troca culturas como folha de cálculo. Os pormenores estão em [Importação e exportação](manual:import-and-export).
