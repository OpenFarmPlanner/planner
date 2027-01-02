As áreas da exploração organizam-se em três níveis:

- **Exploração**: um local da sua exploração, como o terreno junto à casa ou um campo arrendado. Um projeto tem pelo menos uma exploração.
- **Parcela**: uma parte de uma exploração, como um campo ou um túnel.
- **Canteiro**: a área mais pequena onde as culturas crescem. As séries são atribuídas a canteiros.

Encontra tudo em **Áreas de cultivo**. A vista de lista mostra a estrutura em árvore e a [vista gráfica](manual:graphic) como planta à escala. Ambas usam os mesmos dados.

## Criar parcelas e canteiros

1. Abra **Áreas de cultivo**.
2. Passe o rato sobre uma exploração ou parcela e escolha o ícone de mais para criar por baixo uma parcela ou um canteiro. No telemóvel, toque na exploração ou na parcela e selecione **Adicionar parcela** ou **Adicionar canteiro** no menu de três pontos.
3. Introduza o nome, o comprimento e a largura diretamente na tabela.

### Vários canteiros de uma só vez

No menu de contexto de uma parcela, **Adicionar vários canteiros** cria canteiros do mesmo tamanho de uma só vez. **Duplicar parcela** copia a parcela com os respetivos canteiros.

### Outras explorações

Se cultivar em vários locais, crie mais em **Explorações**, com morada, coordenadas, tipo de solo ou descrição. Depois atribua as parcelas à exploração certa.

## Editar e remover

- Edite os registos diretamente na tabela.
- Não existe um tamanho máximo fixo. Um canteiro não pode ser maior do que a sua parcela, nem uma parcela maior do que a sua exploração; se um tamanho não couber, a mensagem indica a área do elemento superior.
- Quando o cultivo iniciado ou tarefas concluídas bloqueiam uma alteração de medidas na época selecionada, o diálogo explica o motivo e o passo seguinte (escolher uma época posterior, criar a época seguinte ou registar o fim da colheita ou a data de fim da cultura). Se as medidas foram apenas introduzidas incorretamente, é possível passar diretamente para **Corrigir as medidas** no mesmo diálogo sem voltar a introduzir os valores.
- Se alterar o comprimento de uma parcela, os canteiros com o mesmo comprimento mudam com ela. Os canteiros mais curtos ficam como estão enquanto couberem; caso contrário, recebem o novo comprimento. A mensagem indica o número de canteiros e os comprimentos. Depois de alongar, **Repor os canteiros em …** repõe apenas os canteiros; depois de encurtar, é possível anular tudo em conjunto. Se houver séries que já não cabem, o diálogo mostra primeiro os novos valores e **Encurtar tudo em conjunto** guarda num só passo. Os canteiros sem comprimento e largura e os que atravessam a parcela não mudam.
- Se encurtar um canteiro e as suas séries já não couberem, o diálogo mostra os novos valores. **Encurtar canteiro e séries** guarda tudo num só passo: cada série mantém a sua parte do canteiro e as linhas demasiado compridas ficam com o novo comprimento. É possível anular tudo em conjunto no histórico de versões. As culturas colocadas no gráfico e o cultivo já iniciado não são encurtados.
- O ícone **Criar série para este canteiro** planeia diretamente num canteiro.
- Mudar o nome, remover e outras ações estão no menu de contexto do botão direito.
- Ao remover uma área, escolha se os registos se mantêm. Ao mantê-los, a área é preservada nos trabalhos registados e as atribuições apenas planeadas são limpas.
- Remova num só passo vários canteiros ou várias parcelas da mesma exploração: selecione-os com `Shift`, `Ctrl` ou `⌘` + clique (em ecrãs táteis, prima longamente e escolha **Selecionar vários**) e escolha **Remover áreas**. Confirma no máximo uma vez, e **Anular** repõe todos em conjunto.

## Ambiente de cultivo e rotação de culturas

Defina o ambiente de cultivo de uma parcela: **Ar livre**, **Túnel** ou **Estufa**. Mostre a coluna opcional **Ambiente de cultivo** através de **Colunas** na tabela ou altere-o em **Condições do local** nos detalhes da parcela. Os canteiros apresentam o ambiente de cultivo da respetiva parcela apenas para leitura. As culturas podem ter períodos próprios para cada ambiente, ver [Culturas](manual:crops#periodos-sazonais).

A rotação de culturas é verificada por canteiro assim que atribui um canteiro a uma série. Ver [Plano de cultivo](manual:planting-plans#rotacao-de-culturas-e-canteiros-adequados).
